import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { FIELD_INFO, SUGGESTIONS, baselineRule, decodeValue, decodeVehicleData, normalizeRule } from '../public/decode.js';
import { VEHICLE_FIELDS, parseFrame } from '../src/bstpl.js';
import { createConversions } from '../src/conversions.js';
import { SAMPLE } from './bstpl.test.js';

test('field list matches the parser and every suggestion names a real field', () => {
  assert.deepEqual(FIELD_INFO.map(f => f.name), VEHICLE_FIELDS);
  assert.deepEqual(FIELD_INFO.map(f => f.number), Array.from({ length: 143 }, (_, i) => i + 22));
  for (const name of Object.keys(SUGGESTIONS)) assert.ok(VEHICLE_FIELDS.includes(name), name);
  for (const s of Object.values(SUGGESTIONS)) assert.ok(['confirmed', 'likely', 'possible', 'unknown'].includes(s.confidence) && s.reason);
});
test('baseline is plain hex to decimal, except VIN text and documented gear codes', () => {
  const values = decodeVehicleData(parseFrame(SAMPLE).vehicleData, {});
  assert.equal(values.soc.value, 973);
  assert.equal(values.battery_pack_current.value, 10092);
  assert.equal(values.vin.value, 'LC04S24SXRE000399');
  assert.equal(values.gear_position.label, 'N');
  assert.equal(values.brake_pedal_position.value, 255);
  assert.equal(baselineRule('soc').scale, 1);
});
test('suggestions give plausible values for the sample where the document allows it', () => {
  const v = decodeVehicleData(parseFrame(SAMPLE).vehicleData, SUGGESTIONS);
  assert.equal(v.soc.value, 97.3); assert.equal(v.soc.status, 'ok');
  assert.equal(v.soc_power_battery.value, 98);
  assert.equal(v.battery_pack_current.value, 9.2);
  assert.equal(v.max_cell_voltage.value, 3.313);
  assert.equal(v.battery_temp_2.value, 29);
  assert.equal(v.brake_pedal_position.status, 'not_available');
  assert.equal(v.abs_active.label, 'Not available');
  assert.equal(v.vehicle_speed.status, 'out_of_range', 'doubtful sample value is flagged');
});
test('decodeValue handles not-available, non-hex, ranges and named values', () => {
  const rule = { type: 'hex', scale: 0.1, offset: -40, unit: '°C', min: -40, max: 100, invalid: ['FFFF'], enum: null };
  assert.deepEqual(decodeValue('0258', rule), { raw: '0258', value: 20, label: null, unit: '°C', status: 'ok' });
  assert.equal(decodeValue('ffff', rule).status, 'not_available');
  assert.equal(decodeValue('1G', rule).status, 'invalid');
  assert.equal(decodeValue('2710', rule).status, 'out_of_range');
  assert.equal(decodeValue(undefined, rule).status, 'missing');
  assert.equal(decodeValue('02', { ...rule, scale: 1, offset: 0, min: null, max: null, enum: { 2: 'Error' } }).label, 'Error');
});
test('normalizeRule validates console input', () => {
  assert.deepEqual(normalizeRule({ type: 'hex', scale: '0.1', offset: '-40', unit: ' °C ', min: '', max: '100', invalid: 'ff, FFFF', enum: { 0: 'Off' }, note: ' x ' }).rule,
    { type: 'hex', scale: 0.1, offset: -40, unit: '°C', min: null, max: 100, invalid: ['FF', 'FFFF'], enum: { 0: 'Off' }, note: 'x' });
  for (const bad of [null, { type: 'float' }, { type: 'hex', scale: 0 }, { type: 'hex', scale: 'abc' }, { type: 'hex', min: 5, max: 1 }, { type: 'hex', invalid: 'zz!' }, { type: 'hex', enum: { x: 'y' } }])
    assert.ok(normalizeRule(bad).error, JSON.stringify(bad));
});
test('conversion API: admins save and reset rules, users only read, and decoding follows the saved rule', async t => {
  const saved = new Map();
  const pool = { async query(sql, args) {
    if (sql.startsWith('SELECT field')) return { rows: [...saved].map(([field, { rule, status }]) => ({ field, rule, status, updated_by: 'tester', updated_at: null })) };
    if (sql.startsWith('INSERT INTO field_conversions')) { saved.set(args[0], { rule: JSON.parse(args[1]), status: args[2] }); return { rows: [] }; }
    if (sql.startsWith('DELETE FROM field_conversions')) { saved.delete(args[0]); return { rows: [] }; }
    return { rows: [{ device_id: 'A1', vehicle_data: { soc: '03CD' } }] };
  } };
  const conversions = createConversions(pool); await conversions.load();
  let role = 'user';
  const app = express(); app.use(express.json()); app.use((req, res, next) => { req.auth = { role, username: 'tester' }; next(); }); app.use('/api', conversions.router);
  const server = app.listen(0, '127.0.0.1'); await once(server, 'listening'); t.after(() => new Promise(r => server.close(r)));
  const call = async (path, method = 'GET', body) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); return { status: r.status, body: await r.json() }; };
  const list = await call('conversions');
  assert.equal(list.body.length, 143);
  assert.equal(list.body.find(f => f.name === 'soc').suggestion.scale, 0.1);
  assert.equal((await call('conversions/soc', 'PUT', { type: 'hex', scale: 0.1 })).status, 403);
  assert.equal((await call('conversions/samples')).body[0].vehicle_data.soc, '03CD');
  role = 'admin';
  assert.equal((await call('conversions/nope', 'PUT', { type: 'hex' })).status, 404);
  assert.equal((await call('conversions/soc', 'PUT', { type: 'hex', scale: 0 })).status, 400);
  assert.equal(conversions.decode({ soc: '03CD' }).soc.value, 973);
  assert.equal((await call('conversions/soc', 'PUT', { type: 'hex', scale: 0.1, unit: '%', min: 0, max: 100 })).status, 200);
  assert.equal(conversions.decode({ soc: '03CD' }).soc.value, 97.3);
  const status = async name => (await call('conversions')).body.find(f => f.name === name).status;
  assert.equal(await status('soc'), 'accepted');
  assert.equal((await call('conversions/soc', 'DELETE')).status, 200);
  assert.equal(conversions.decode({ soc: '03CD' }).soc.value, 973);
  assert.equal(await status('soc'), 'pending');
  // Accept applies the suggestion; reject keeps hex → decimal with the reason; official method overrides both.
  assert.equal((await call('conversions/soc/accept', 'POST')).status, 200);
  assert.equal(conversions.decode({ soc: '03CD' }).soc.value, 97.3);
  assert.equal((await call('conversions/soc/reject', 'POST', { reason: 'scale unknown' })).status, 200);
  assert.equal(await status('soc'), 'rejected');
  assert.equal(conversions.decode({ soc: '03CD' }).soc.value, 973);
  assert.match(saved.get('soc').rule.note, /scale unknown/);
  assert.equal((await call('conversions/soc', 'PUT', { type: 'hex', scale: 0.1, unit: '%', status: 'confirmed' })).status, 200);
  assert.equal(await status('soc'), 'confirmed');
  assert.equal(conversions.decode({ soc: '03CD' }).soc.value, 97.3);
  assert.equal((await call('conversions/soc', 'PUT', { type: 'hex', status: 'rejected' })).status, 400);
  assert.equal((await call('conversions/vin/accept', 'POST')).status, 200);
  role = 'user';
  for (const [path, method] of [['conversions/soc/accept', 'POST'], ['conversions/soc/reject', 'POST'], ['conversions/soc', 'DELETE']]) assert.equal((await call(path, method)).status, 403);
});
