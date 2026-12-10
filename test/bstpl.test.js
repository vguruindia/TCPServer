import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFrame, createFrameSplitter, VEHICLE_FIELDS, ParseError, STORE_SQL, storeParams } from '../src/bstpl.js';

// Sample packet from the BSTPL-17IS protocol document v8.0.9.
export const SAMPLE = 'BSTPL$1,860560067200198,A,030325,042525,17.347904,N,78.515053,E,20,0,088,44,27,0,4.19,1,1,0,V8.0.6,0,{2211,01DC,276C,62,44332211,03,01,02,01,01,02,01,00,01,02,0201,0403,0001,45,07,46,03CD,0CF1,0CED,63,32,079A,00000CBD,22,01,LC04S24SXRE000399,0322,5544,46,68,68,20,00,01,4C,2AF8,4B,4A,2AF8,49,0000,0033,8A,9E,4C,01DA,00,00,77,09,96,05,03,05,04,B3,01,02,03,04,00,01,01,01,02,02,01,01,C1,C2,C3,C4,C7,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,1,02,77,88,01,01,33,44,55,66,59D8,11223344,88,02,02,02,01,01,01,02,02,01,02,02,01,03,03,03,03,FF,03,03,03,03,03,FF,03,03,03,03,FF,03,03,03,L}#';

test('names all 143 vehicle fields (protocol fields 22–164)', () => {
  assert.equal(VEHICLE_FIELDS.length, 143);
  assert.equal(new Set(VEHICLE_FIELDS).size, 143);
});
test('parses the protocol document sample', () => {
  const p = parseFrame(SAMPLE);
  assert.equal(p.deviceId, '860560067200198');
  assert.deepEqual([p.packetType, p.packetName, p.gpsValid, p.live], [1, 'NORMAL', true, true]);
  assert.equal(p.deviceTime.toISOString(), '2025-03-03T04:25:25.000Z', 'device date/time read as UTC by default');
  assert.equal(p.deviceClock, '030325 042525');
  assert.equal(parseFrame(SAMPLE, { utcOffsetMinutes: 330 }).deviceTime.toISOString(), '2025-03-02T22:55:25.000Z', 'IST when configured');
  assert.deepEqual([p.latitude, p.longitude, p.speedKmph, p.odometer, p.heading, p.satellites, p.gsmSignal], [17.347904, 78.515053, 20, 0, 88, 44, 27]);
  assert.deepEqual([p.boxOpen, p.internalBatteryV, p.mainPower, p.ignition, p.firmware], [false, 4.19, true, true, 'V8.0.6']);
  assert.equal(p.vehicleFieldCount, 143);
  assert.equal(p.vehicleData.vehicle_speed, '2211');
  assert.equal(p.vehicleData.vin, 'LC04S24SXRE000399');
  assert.equal(p.vehicleData.alcohol_sensor, '59D8');
  assert.equal(p.vehicleData.tractor_trailer_abs_warning, '03');
});
test('parses alert types, history packets, south/west coordinates and packets without vehicle data', () => {
  const sos = parseFrame(SAMPLE.replace('BSTPL$1', 'BSTPL$9').replace('17.347904,N,78.515053,E', '17.347904,S,78.515053,W').replace('L}#', 'H}#'));
  assert.deepEqual([sos.packetName, sos.live, sos.latitude, sos.longitude], ['SOS', false, -17.347904, -78.515053]);
  const short = parseFrame('BSTPL$1,SIM00001,V,000000,000000,0.000000,N,0.000000,E,0,0,000,00,10,0,4.10,1,0,0,V8.0.6,0,L}#');
  assert.deepEqual([short.gpsValid, short.deviceTime, short.vehicleData, short.live, short.ignition], [false, null, null, true, false]);
});
test('keeps extra vehicle fields from newer firmware under positional names', () => {
  const p = parseFrame(SAMPLE.replace(',L}#', ',AA,BB,L}#'));
  assert.equal(p.vehicleFieldCount, 145);
  assert.equal(p.vehicleData.field_165, 'AA');
  assert.equal(p.vehicleData.field_166, 'BB');
});
test('parses SC_1_0 firmware packets with a decimal odometer', () => {
  // Basic fields from a live 860560062406097 packet, with the document's vehicle block.
  const frame = 'BSTPL$1,860560062406097,A,101226,013342,17.429028,N,78.339386,E,0,54.294,025,31,23,0,4.19,1,0,0,SC_1_0,0,' + SAMPLE.slice(SAMPLE.indexOf('{'));
  const p = parseFrame(frame);
  assert.deepEqual([p.deviceId, p.odometer, p.heading, p.satellites, p.gsmSignal, p.firmware, p.vehicleFieldCount], ['860560062406097', 54.294, 25, 31, 23, 'SC_1_0', 143]);
  assert.equal(p.deviceTime.toISOString(), '2026-12-10T01:33:42.000Z');
  for (const bad of ['54.2945', '-1', '1e3', '54.'])
    assert.throws(() => parseFrame(frame.replace(',54.294,', `,${bad},`)), /odometer/, bad);
});
test('rejects malformed packets with a reason', () => {
  for (const [frame, reason] of [
    [SAMPLE.replace(',A,030325', ',X,030325'), /GPS validity/],
    [SAMPLE.replace('BSTPL$1', 'BSTPL$0'), /packet type/],
    [SAMPLE.replace(',20,0,088', ',fast,0,088'), /speed/],
    [SAMPLE.replace('17.347904', '97.347904'), /latitude out of range/],
    [SAMPLE.replace('L}#', 'X}#'), /L} or H}/],
    ['BSTPL$1,ID,A#', /at least 22/],
    [SAMPLE.replace('LC04', 'LC\u000104'), /printable/]
  ]) assert.throws(() => parseFrame(frame), error => error instanceof ParseError && reason.test(error.message), String(reason));
});
test('splits a stream into frames across chunk boundaries and skips noise', () => {
  const split = createFrameSplitter();
  assert.deepEqual(split('noise BSTP'), []);
  assert.deepEqual(split('L$1,A,B#BSTPL$2,C'), ['BSTPL$1,A,B#']);
  assert.deepEqual(split(',D#\r\n'), ['BSTPL$2,C,D#']);
  assert.deepEqual(split('x'.repeat(20000)), []);
  assert.deepEqual(split('BSTPL$3,E#'), ['BSTPL$3,E#']);
});
test('store statement writes the packet and only refreshes the live row with data that is not older', () => {
  assert.match(STORE_SQL, /INSERT INTO device_packets/);
  assert.match(STORE_SQL, /ON CONFLICT \(device_id\) DO UPDATE/);
  assert.match(STORE_SQL, /WHERE COALESCE\(EXCLUDED\.device_time, EXCLUDED\.received_at\) >= COALESCE\(device_live\.device_time, device_live\.received_at\)/);
  const params = storeParams(parseFrame(SAMPLE), { sessionId: 's', receivedAt: new Date(0), frame: SAMPLE });
  assert.equal(params.length, (STORE_SQL.match(/\$\d+/g) || []).reduce((max, p) => Math.max(max, Number(p.slice(1))), 0));
  assert.equal(params[7], '030325 042525');
  assert.equal(JSON.parse(params[22]).vin, 'LC04S24SXRE000399');
  assert.equal(params[23], SAMPLE);
});
