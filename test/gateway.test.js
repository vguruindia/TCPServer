import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createGateway } from '../src/gateway.js';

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
  const { gateway, connect } = await setup(t, async () => { throw new Error('offline'); });
  const socket = connect(); await once(socket, 'close');
  await until(() => gateway.connections.size === 0);
  assert.equal(gateway.snapshot().errors, 1);
});
test('payload persistence errors terminate ingress and finalize the session with failure reason', async t => {
  const { gateway, calls, connect } = await setup(t, async (sql, params) => {
    if (sql.startsWith('INSERT INTO raw_tcp_payloads')) throw new Error('write failed');
    return { rows: [{ id: params[0] }] };
  });
  const socket = connect(); socket.write('test'); await once(socket, 'close');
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
