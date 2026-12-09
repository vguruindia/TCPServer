import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { createDevicesRouter, loadPolicy, flushSeen } from '../src/devices.js';

async function setup(t, role, respond = () => ({ rows: [], rowCount: 1 })) {
  const calls = []; let changes = 0;
  const pool = { async query(sql, args) { calls.push({ sql, args }); return respond(sql, args); } };
  const app = express(); app.use(express.json());
  app.use((req, res, next) => { req.auth = { role, username: 'tester' }; next(); });
  app.use('/api', createDevicesRouter(pool, { onChange: async () => { changes++; }, onlineDevices: () => new Set(['A1']) }));
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const request = async (path, method = 'GET', body) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: r.status, body: await r.json() };
  };
  return { calls, request, changes: () => changes };
}

test('regular users can read but not change the allowlist, mode, customers or mappings', async t => {
  const { calls, request } = await setup(t, 'user');
  for (const [path, method, body] of [['devices','POST',{deviceIds:['A1']}],['devices/A1','PATCH',{enabled:false}],['devices/A1','DELETE'],['devices/detected/A1','DELETE'],
    ['gateway/access-mode','PUT',{mode:'enforce'}],['customers','POST',{code:'C',name:'C'}],['customer-mappings','PUT',{deviceIds:['A1'],customerId:'x'}],['customer-mappings/A1','DELETE']])
    assert.equal((await request(path, method, body)).status, 403, `${method} ${path}`);
  assert.equal(calls.length, 0);
  for (const path of ['devices', 'devices/detected', 'customers', 'customer-mappings']) assert.equal((await request(path)).status, 200, path);
  assert.equal((await request('gateway/access-mode')).body.mode, 'monitor');
});
test('adding devices normalizes, de-duplicates and accepts pasted lists; then reloads the allowlist', async t => {
  const { calls, request, changes } = await setup(t, 'admin', sql => sql.startsWith('INSERT') ? { rows: [{ inserted: true }, { inserted: false }] } : { rows: [], rowCount: 0 });
  const r = await request('devices', 'POST', { deviceIds: 'abc1, ABC1\n860560067200198 ;', label: ' Depot A ' });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body, { added: 1, updated: 1 });
  assert.deepEqual(calls[0].args, [['ABC1', '860560067200198'], 'Depot A', 'tester']);
  assert.equal(changes(), 1);
});
test('invalid device IDs, empty lists and oversized batches are rejected without database writes', async t => {
  const { calls, request, changes } = await setup(t, 'admin');
  for (const deviceIds of ['bad-id', '', '123456789012345678901', Array.from({ length: 5001 }, (_, i) => `D${i}`)])
    assert.equal((await request('devices', 'POST', { deviceIds })).status, 400);
  assert.equal((await request('devices/bad-id', 'PATCH', { enabled: false })).status, 400);
  assert.equal((await request('devices/A1', 'PATCH', { enabled: 'no' })).status, 400);
  assert.equal(calls.length, 0); assert.equal(changes(), 0);
});
test('disabling and removing devices reload the allowlist; missing devices answer 404', async t => {
  const { request, changes } = await setup(t, 'admin', sql => sql.startsWith('UPDATE') ? { rows: [{ device_id: 'A1', enabled: false }] } : { rows: [], rowCount: sql.includes('MISSING') ? 0 : 1 });
  assert.equal((await request('devices/a1', 'PATCH', { enabled: false })).status, 200);
  assert.equal((await request('devices/A1', 'DELETE')).status, 200);
  assert.equal(changes(), 2);
});
test('access mode accepts only monitor or enforce and records who changed it', async t => {
  const { calls, request, changes } = await setup(t, 'admin');
  assert.equal((await request('gateway/access-mode', 'PUT', { mode: 'block' })).status, 400);
  assert.equal((await request('gateway/access-mode', 'PUT', { mode: 'enforce' })).status, 200);
  assert.deepEqual(calls[0].args, ['enforce', 'tester']);
  assert.equal(changes(), 1);
});
test('customer mapping is validated and does not touch the allowlist', async t => {
  const { calls, request, changes } = await setup(t, 'admin');
  const id = '6f1c2d3e-4a5b-4c6d-8e7f-001122334455';
  assert.equal((await request('customers', 'POST', { code: 'bad code', name: 'X' })).status, 400);
  assert.equal((await request('customer-mappings', 'PUT', { deviceIds: ['A1'] })).status, 400);
  assert.equal(calls.length, 0);
  const r = await request('customer-mappings', 'PUT', { deviceIds: 'a1 a2', customerId: id });
  assert.equal(r.status, 200); assert.equal(r.body.assigned, 2);
  assert.deepEqual(calls[0].args, [['A1', 'A2'], id, 'tester']);
  assert.doesNotMatch(calls[0].sql, /allowed_devices/);
  assert.equal(changes(), 0);
});
test('duplicate customer codes and deleting customers with devices return 409', async t => {
  const { request } = await setup(t, 'admin', sql => { const e = new Error('x'); e.code = sql.startsWith('INSERT') ? '23505' : '23503'; throw e; });
  assert.equal((await request('customers', 'POST', { code: 'mct', name: 'Metro' })).status, 409);
  assert.equal((await request('customers/6f1c2d3e-4a5b-4c6d-8e7f-001122334455', 'DELETE')).status, 409);
});
test('detected devices include storage status, customer, numeric counters and online state', async t => {
  const { request } = await setup(t, 'user', () => ({ rows: [
    { device_id: 'A1', protocol: 'BSTPL', connections: '3', bytes_received: '9000', status: 'allowed', customer_id: 'c', customer_name: 'Metro' },
    { device_id: 'B2', protocol: 'AIS140', connections: '1', bytes_received: '10', status: 'not_allowed', customer_id: null } ] }));
  const { status, body } = await request('devices/detected');
  assert.equal(status, 200);
  assert.deepEqual(body.map(r => [r.device_id, r.online, r.connections, r.bytes_received, r.status]), [['A1', true, 3, 9000, 'allowed'], ['B2', false, 1, 10, 'not_allowed']]);
});
test('policy loads the mode and enabled devices; detected devices flush as one statement', async () => {
  const calls = [];
  const pool = { async query(sql, args) { calls.push({ sql, args }); return sql.includes('gateway_settings') ? { rows: [{ value: 'enforce' }] } : { rows: [{ device_id: 'A1' }] }; } };
  const policy = await loadPolicy(pool);
  assert.equal(policy.mode, 'enforce'); assert.ok(policy.allowed.has('A1'));
  calls.length = 0;
  await flushSeen(pool, []); assert.equal(calls.length, 0);
  await flushSeen(pool, [{ deviceId: 'X', protocol: 'BSTPL', firstSeen: 'a', lastSeen: 'b', connections: 2, bytes: 50, lastIp: '1.2.3.4', access: 'rejected' }]);
  assert.equal(calls.length, 1); assert.deepEqual(calls[0].args, [['X'], ['BSTPL'], ['a'], ['b'], [2], [50], ['1.2.3.4'], ['rejected']]);
});
