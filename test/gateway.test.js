import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createGateway } from '../src/gateway.js';

const bstpl = id => `BSTPL$1,${id},A,030325,042525,17.347904,N,78.515053,E,20,0,088,44,27,0,4.19,1,1,0,V8.0.6,0,L}#`;
const allow = (...ids) => ({ policy: { mode: 'enforce', allowed: new Set(ids) } });

async function until(check) {
  const end = Date.now()+5000;
  while (!check()) { if (Date.now() > end) throw new Error('Condition timed out'); await delay(10); }
}
async function setup(t, query, options = {}) {
  const calls = [];
  const pool = { async query(sql, params) { calls.push({ sql, params }); if (query) return query(sql, params); return { rows: [{ id: params[0] }] }; } };
  const gateway = createGateway(pool, { onError() {}, ...options });
  gateway.server.listen(0, '127.0.0.1'); await once(gateway.server, 'listening');
  t.after(() => gateway.close());
  return { gateway, calls, connect: () => net.createConnection({ port: gateway.server.address().port, host: '127.0.0.1' }) };
}
test('captures immediate bytes while session creation is delayed; preserves write order and close totals', async t => {
  const { gateway, calls, connect } = await setup(t, async (sql, params) => { if (sql.startsWith('INSERT INTO tcp_sessions')) await delay(40); return { rows: [{ id: params[0] }] }; });
  const socket = connect(); socket.end(Buffer.from([0, 255, 65, 10])); await once(socket, 'close');
  await until(() => calls.some(c => c.sql.startsWith('UPDATE')));
  assert.equal(gateway.connections.size, 0);
  assert.equal(gateway.snapshot().totalBytesIn, 4);
  assert.equal(calls[1].params[2], '00ff410a');
  assert.equal(calls[2].params[0], 4);
  assert.equal(calls[2].params[2], 'CLIENT_DISCONNECTED');
});
test('handles 100 persistent clients and records administrative disconnect reason', async t => {
  const { gateway, calls, connect } = await setup(t);
  const clients = Array.from({ length: 100 }, connect);
  t.after(() => clients.forEach(s => s.destroy()));
  await Promise.all(clients.map(s => once(s, 'connect')));
  clients.forEach(s => s.write('ping'));
  await until(() => gateway.snapshot().totalBytesIn === 400);
  assert.equal(gateway.snapshot().activeCount, 100);
  const id = gateway.snapshot().connections[0].socketId;
  assert.equal(gateway.disconnect(id), true);
  await until(() => calls.some(c => c.params?.[2] === 'ADMIN_DISCONNECTED'));
  assert.equal(gateway.disconnect('missing'), false);
});
test('database failures close sockets and leave no phantom registry entries', async t => {
  const { gateway, connect } = await setup(t, async () => { throw new Error('offline'); }, allow('860560067200198'));
  const socket = connect(); socket.write(bstpl('860560067200198')); await once(socket, 'close');
  await until(() => gateway.connections.size === 0);
  assert.equal(gateway.snapshot().errors, 1);
});
test('payload persistence errors terminate ingress and finalize the session with failure reason', async t => {
  const { gateway, calls, connect } = await setup(t, async (sql, params) => {
    if (sql.startsWith('INSERT INTO raw_tcp_payloads')) throw new Error('write failed');
    return { rows: [{ id: params[0] }] };
  }, allow('860560067200198'));
  const socket = connect(); socket.write(bstpl('860560067200198')); await once(socket, 'close');
  await until(() => calls.some(c => c.sql.startsWith('UPDATE')));
  assert.equal(gateway.snapshot().errors, 1);
  assert.equal(gateway.connections.size, 0);
  assert.equal(calls.find(c => c.sql.startsWith('UPDATE tcp_sessions')).params[2], 'DATABASE_ERROR');
});
test('closes idle initial connections with an explicit reason', async t => {
  const { calls, connect } = await setup(t, null, { firstDataTimeoutMs: 25 });
  const socket=connect(); await once(socket,'close');
  await until(()=>calls.some(c=>c.sql.startsWith('UPDATE tcp_sessions')));
  assert.equal(calls.find(c=>c.sql.startsWith('UPDATE tcp_sessions')).params[2],'FIRST_DATA_TIMEOUT');
});
test('limits traffic bursts before enqueueing oversized payloads', async t => {
  const { calls, connect }=await setup(t,null,{burstBytes:8,bytesPerSecond:1});
  const socket=connect(); socket.write('this exceeds the configured burst'); await once(socket,'close');
  await until(()=>calls.some(c=>c.sql.startsWith('UPDATE tcp_sessions')));
  assert.equal(calls.find(c=>c.sql.startsWith('UPDATE tcp_sessions')).params[2],'RATE_LIMIT');
  assert.equal(calls.filter(c=>c.sql.startsWith('INSERT INTO raw_tcp_payloads')).length,0);
});
test('limits simultaneous sockets per source IP', async t => {
  const { gateway,connect }=await setup(t,null,{maxConnectionsPerIP:1});
  const first=connect();t.after(()=>first.destroy());await once(first,'connect');
  await until(()=>gateway.connections.size===1);
  const second=connect();await once(second,'close');
  assert.equal(gateway.connections.size,1);
});
test('applies inactivity timeout after receiving data', async t => {
  const { calls,connect }=await setup(t,null,{firstDataTimeoutMs:1000,idleTimeoutMs:25});
  const socket=connect();socket.write('ping');await once(socket,'close');
  await until(()=>calls.some(c=>c.sql.startsWith('UPDATE tcp_sessions')));
  assert.equal(calls.find(c=>c.sql.startsWith('UPDATE tcp_sessions')).params[2],'IDLE_TIMEOUT');
});

test('enforce mode stores allowed devices with their device ID, including a header split across chunks', async t => {
  const { gateway, calls, connect } = await setup(t, null, allow('860560067200198'));
  const socket = connect(); await once(socket, 'connect');
  const frame = bstpl('860560067200198');
  socket.write(frame.slice(0, 12)); await delay(30); socket.write(frame.slice(12));
  await until(() => calls.filter(c => c.sql.startsWith('INSERT INTO raw_tcp_payloads')).length === 2);
  const session = calls.find(c => c.sql.startsWith('INSERT INTO tcp_sessions'));
  assert.equal(session.params[4], '860560067200198');
  assert.ok(calls.some(c => c.sql.startsWith('UPDATE allowed_devices')));
  const stored = calls.filter(c => c.sql.startsWith('INSERT INTO raw_tcp_payloads')).map(c => Buffer.from(c.params[2], 'hex').toString()).join('');
  assert.equal(stored, frame);
  assert.equal(gateway.snapshot().connections[0].access, 'allowed');
  socket.destroy();
});
test('enforce mode discards data from devices not on the allowlist and logs them', async t => {
  const { gateway, calls, connect } = await setup(t, null, allow('860560067200198'));
  const socket = connect(); socket.write(bstpl('ABC123')); await once(socket, 'close');
  await until(() => gateway.connections.size === 0);
  assert.equal(calls.length, 0);
  assert.equal(gateway.snapshot().rejected, 1);
  assert.ok(gateway.snapshot().discardedBytes > 0);
  const seen = gateway.drainSeen();
  assert.equal(seen.length, 1);
  assert.deepEqual([seen[0].deviceId, seen[0].protocol, seen[0].connections, seen[0].access], ['ABC123', 'BSTPL', 1, 'rejected']);
  assert.equal(seen[0].bytes, bstpl('ABC123').length);
  assert.equal(gateway.drainSeen().length, 0);
});
test('enforce mode closes streams with no device ID within the identification limit', async t => {
  const { gateway, calls, connect } = await setup(t, null, { ...allow('X1'), identifyBytes: 64 });
  const socket = connect(); socket.write('x'.repeat(100)); await once(socket, 'close');
  await until(() => gateway.connections.size === 0);
  assert.equal(calls.length, 0);
  assert.equal(gateway.drainSeen().length, 0);
});
test('enforce mode stores nothing for connections that close before identifying', async t => {
  const { gateway, calls, connect } = await setup(t, null, allow('X1'));
  const socket = connect(); socket.end('BSTPL$1,X'); await once(socket, 'close');
  await until(() => gateway.connections.size === 0);
  await delay(20);
  assert.equal(calls.length, 0);
});
test('reads the IMEI of AIS-140 frames', async t => {
  const { calls, connect } = await setup(t, null, allow('861234050098765'));
  const socket = connect(); await once(socket, 'connect');
  socket.write('$AIS140,ABCD,1.0.0,NR,01,123,861234050098765,KA01AB1234,1,*5A\r\n');
  await until(() => calls.some(c => c.sql.startsWith('INSERT INTO tcp_sessions')));
  assert.equal(calls.find(c => c.sql.startsWith('INSERT INTO tcp_sessions')).params[4], '861234050098765');
  socket.destroy();
});
test('monitor mode stores unknown devices and still records them as unknown', async t => {
  const { gateway, calls, connect } = await setup(t);
  const socket = connect(); await once(socket, 'connect');
  socket.write(bstpl('unknown42'));
  await until(() => calls.some(c => c.sql.startsWith('INSERT INTO raw_tcp_payloads')));
  assert.equal(calls.find(c => c.sql.startsWith('INSERT INTO tcp_sessions')).params[4], 'UNKNOWN42');
  assert.equal(gateway.snapshot().connections[0].access, 'unknown');
  const seen = gateway.drainSeen()[0];
  assert.deepEqual([seen.deviceId, seen.access], ['UNKNOWN42', 'unknown']);
  assert.ok(gateway.onlineDevices().has('UNKNOWN42'));
  socket.destroy();
});
test('removing a device from the allowlist closes its live connection in enforce mode', async t => {
  const { gateway, calls, connect } = await setup(t, null, allow('DEV1', 'DEV2'));
  const one = connect(), two = connect(); t.after(() => two.destroy());
  await Promise.all([once(one, 'connect'), once(two, 'connect')]);
  one.write(bstpl('DEV1')); two.write(bstpl('DEV2'));
  await until(() => calls.filter(c => c.sql.startsWith('INSERT INTO raw_tcp_payloads')).length === 2);
  gateway.setPolicy({ mode: 'enforce', allowed: new Set(['DEV2']) });
  await once(one, 'close');
  await until(() => calls.some(c => c.params?.[2] === 'DEVICE_NOT_ALLOWED'));
  assert.equal(gateway.snapshot().activeCount, 1);
  assert.equal(gateway.snapshot().connections[0].deviceId, 'DEV2');
});
test('switching to monitor mode keeps unknown connections open', async t => {
  const { gateway, calls, connect } = await setup(t, null, { policy: { mode: 'monitor', allowed: new Set() } });
  const socket = connect(); t.after(() => socket.destroy()); await once(socket, 'connect');
  socket.write(bstpl('DEV9'));
  await until(() => calls.some(c => c.sql.startsWith('INSERT INTO raw_tcp_payloads')));
  gateway.setPolicy({ mode: 'monitor', allowed: new Set(['DEV9']) });
  assert.equal(gateway.snapshot().connections[0].access, 'allowed');
  gateway.setPolicy({ mode: 'enforce', allowed: new Set() });
  await once(socket, 'close');
});

test('reports allowed devices too, with protocol and bytes of connections still open, without double counting', async t => {
  const { gateway, calls, connect } = await setup(t, null, allow('861234050098765'));
  const socket = connect(); await once(socket, 'connect');
  const frame = '$AIS140,ABCD,1.0.0,NR,01,123,861234050098765,KA01AB1234,1,*5A\r\n';
  socket.write(frame);
  await until(() => calls.some(c => c.sql.startsWith('INSERT INTO raw_tcp_payloads')));
  const first = gateway.drainSeen()[0];
  assert.deepEqual([first.deviceId, first.protocol, first.access, first.connections, first.bytes], ['861234050098765', 'AIS140', 'allowed', 1, frame.length]);
  socket.write('more');
  await until(() => gateway.snapshot().totalBytesIn === frame.length + 4);
  socket.destroy(); await until(() => gateway.connections.size === 0);
  const second = gateway.drainSeen()[0];
  assert.deepEqual([second.connections, second.bytes], [0, 4]);
});

test('allowed devices: each BSTPL packet is parsed and stored with the live row, even when split across chunks', async t => {
  const { calls, gateway, connect } = await setup(t, null, allow('SIM00001'));
  const socket = connect(); await once(socket, 'connect');
  const one = 'BSTPL$1,SIM00001,A,091226,101500,17.347904,N,78.515053,E,42,1200,090,10,25,0,4.10,1,1,0,V8.0.6,0,L}#';
  const two = one.replace('BSTPL$1', 'BSTPL$7');
  socket.write(one + two.slice(0, 30)); await delay(30); socket.write(two.slice(30));
  await until(() => calls.filter(c => c.sql.startsWith('WITH p AS')).length === 2);
  const stored = calls.filter(c => c.sql.startsWith('WITH p AS'));
  assert.deepEqual(stored.map(c => [c.params[0], c.params[3], c.params[11]]), [['SIM00001', 'NORMAL', 42], ['SIM00001', 'OVER_SPEEDING', 42]]);
  assert.equal(stored[0].params[23], one);
  assert.equal(stored[0].params[6].toISOString(), '2026-12-09T04:45:00.000Z', 'IST device time stored as UTC');
  assert.ok(stored[0].params[4], 'session id recorded');
  assert.equal(gateway.snapshot().packets, 2);
  socket.destroy();
});
test('unparseable packets and packets for another device are logged, not stored, and ingestion continues', async t => {
  const { calls, gateway, connect } = await setup(t, null, { ...allow('SIM00001'), maxParseErrorsLogged: 1 });
  const socket = connect(); await once(socket, 'connect');
  socket.write('BSTPL$1,SIM00001,A,091226,101500,17.3,N,78.5,E,fast,0,090,10,25,0,4.10,1,1,0,V8.0.6,0,L}#');
  socket.write('BSTPL$1,OTHER1,A,091226,101500,17.3,N,78.5,E,1,0,090,10,25,0,4.10,1,1,0,V8.0.6,0,L}#');
  await until(() => gateway.snapshot().parseErrors === 2);
  const logged = calls.filter(c => c.sql.startsWith('INSERT INTO packet_parse_errors'));
  assert.equal(logged.length, 1);
  assert.match(logged[0].params[2], /speed/);
  assert.equal(calls.filter(c => c.sql.startsWith('WITH p AS')).length, 0);
  assert.equal(gateway.connections.size, 1);
  socket.destroy();
});
test('devices that are not allowed are never parsed, even in monitor mode', async t => {
  const { calls, connect } = await setup(t);
  const socket = connect(); await once(socket, 'connect');
  socket.write(bstpl('SIM00009'));
  await until(() => calls.some(c => c.sql.startsWith('INSERT INTO raw_tcp_payloads')));
  await delay(20);
  assert.equal(calls.filter(c => c.sql.startsWith('WITH p AS') || c.sql.includes('packet_parse_errors')).length, 0);
  socket.destroy();
});

test('shutdown finalizes every session before close() resolves', async t => {
  const calls = [];
  const pool = { async query(sql, params) { calls.push({ sql, params }); await delay(5); return { rows: [{ id: params[0] }] }; } };
  const gateway = createGateway(pool, { onError() {}, policy: { mode: 'enforce', allowed: new Set(['DEV1', 'DEV2']) } });
  gateway.server.listen(0, '127.0.0.1'); await once(gateway.server, 'listening');
  const clients = ['DEV1', 'DEV2'].map(id => { const s = net.createConnection({ port: gateway.server.address().port, host: '127.0.0.1' }); s.on('error', () => {}); s.on('connect', () => s.write(bstpl(id))); return s; });
  await until(() => calls.filter(c => c.sql.startsWith('INSERT INTO raw_tcp_payloads')).length === 2);
  await gateway.close();
  const finals = calls.filter(c => c.sql.startsWith('UPDATE tcp_sessions'));
  assert.equal(finals.length, 2);
  assert.ok(finals.every(c => c.params[2] === 'SERVER_SHUTDOWN'));
  clients.forEach(s => s.destroy());
});
