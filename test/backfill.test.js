import test from 'node:test';
import assert from 'node:assert/strict';
import { latestPacketInChunks, backfillDevice, createLiveBackfill } from '../src/backfill.js';

const ID = '860560067200198';
const frame = (id, time, flag = 'L') => `BSTPL$1,${id},A,030325,${time},17.347904,N,78.515053,E,20,0,088,44,27,0,4.19,1,1,0,V8.0.6,0,${flag}}#`;
const hex = text => Buffer.from(text, 'latin1').toString('hex');
const chunk = (text, at) => ({ payload_hex: hex(text), received_at: new Date(at) });

test('picks the latest valid packet across chunk boundaries, skipping bad and foreign frames', () => {
  const late = frame(ID, '050000');
  const { best, errors } = latestPacketInChunks(ID, [
    chunk(frame(ID, '042525') + late.slice(0, 30), '2025-03-03T05:00:01Z'),
    chunk(late.slice(30) + frame('999999999999999', '060000') + 'BSTPL$1,garbage#', '2025-03-03T05:00:02Z'),
    chunk(frame(ID, '043000', 'H'), '2025-03-03T05:00:03Z') // older history packet arriving last
  ]);
  assert.equal(best.packet.deviceClock, '030325 050000');
  assert.equal(best.frame, late);
  assert.equal(best.receivedAt.toISOString(), '2025-03-03T05:00:02.000Z');
  assert.equal(errors, 2);
});

function fakePool(sessions, chunksBySession) {
  const calls = [];
  return { calls, async query(sql, params) {
    calls.push({ sql, params });
    if (sql.includes('FROM tcp_sessions WHERE device_id=$1')) return { rows: sessions };
    if (sql.includes('FROM raw_tcp_payloads')) return { rows: chunksBySession[params[0]] ?? [] };
    return { rows: [] };
  } };
}

test('stores the latest packet from the newest session that has one', async () => {
  const pool = fakePool([{ id: 's2' }, { id: 's1' }], { s2: [chunk('noise only', '2025-03-03T06:00:00Z')], s1: [chunk(frame(ID, '042525'), '2025-03-03T05:00:00Z')] });
  const result = await backfillDevice(pool, ID);
  assert.equal(result.status, 'stored');
  assert.equal(result.sessionId, 's1');
  const store = pool.calls.find(c => c.sql.includes('INSERT INTO device_live'));
  assert.equal(store.params[0], ID);
  assert.equal(store.params[4], 's1');
});

test('reports devices without sessions or without a valid packet', async () => {
  assert.equal((await backfillDevice(fakePool([], {}), ID)).status, 'no_sessions');
  const r = await backfillDevice(fakePool([{ id: 's1' }], { s1: [chunk('BSTPL$1,bad#', '2025-03-03T05:00:00Z')] }), ID);
  assert.equal(r.status, 'no_valid_packet');
  assert.equal(r.parseErrors, 1);
});

test('server backfill retries a device that yielded nothing only after it has a newer session', async () => {
  let newest = 's1';
  const raw = [];
  const pool = { async query(sql, params) {
    if (sql.includes('FROM allowed_devices')) return { rows: [{ device_id: ID }] };
    if (sql.includes('DISTINCT ON')) return { rows: [{ device_id: ID, id: newest }] };
    if (sql.includes('FROM tcp_sessions WHERE device_id=$1')) return { rows: [{ id: newest }] };
    if (sql.includes('FROM raw_tcp_payloads')) { raw.push(params[0]); return { rows: [] }; }
    return { rows: [] };
  } };
  const backfill = createLiveBackfill(pool, { log() {} });
  await backfill.run(); await backfill.run();
  assert.deepEqual(raw, ['s1']);
  newest = 's2';
  await backfill.run();
  assert.deepEqual(raw, ['s1', 's2']);
});
