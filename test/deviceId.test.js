import test from 'node:test';
import assert from 'node:assert/strict';
import { extractDevice, extractDeviceId, normalizeDeviceId } from '../src/deviceId.js';

test('extracts the Vehicle ID from BSTPL normal and alert packets', () => {
  assert.equal(extractDeviceId('BSTPL$1,860560067200198,A,030325,042525,'), '860560067200198');
  assert.equal(extractDeviceId('BSTPL$9,860560067200198,A,'), '860560067200198');
  assert.equal(extractDeviceId('BSTPL$1,veh12345678901234567,A'), 'VEH12345678901234567');
});
test('waits for the field to be complete and ignores IDs over 20 characters', () => {
  assert.equal(extractDeviceId('BSTPL$1,8605600672'), null);
  assert.equal(extractDeviceId('BSTPL$1,123456789012345678901,A,'), null);
});
test('extracts the IMEI from AIS-140 frames and prefers the earliest frame', () => {
  assert.equal(extractDeviceId('$AIS140,ABCD,1.0,NR,01,7,861234050098765,KA01,1*5A'), '861234050098765');
  assert.equal(extractDeviceId('$AIS140,ABCD,1.0,NR,01,7,86123405009876'), null);
  assert.equal(extractDeviceId('junk BSTPL$1,FIRST,A,  $AIS140,ABCD,1.0,NR,01,7,861234050098765,'), 'FIRST');
});
test('normalizes manual device IDs', () => {
  assert.equal(normalizeDeviceId(' abc123 '), 'ABC123');
  assert.equal(normalizeDeviceId('abc-123'), null);
  assert.equal(normalizeDeviceId(''), null);
  assert.equal(normalizeDeviceId(42), null);
});
test('reports which protocol carried the device ID', () => {
  assert.deepEqual(extractDevice('BSTPL$1,860560067200198,A,'), { deviceId: '860560067200198', protocol: 'BSTPL' });
  assert.deepEqual(extractDevice('$AIS140,ABCD,1.0,NR,01,7,861234050098765,'), { deviceId: '861234050098765', protocol: 'AIS140' });
  assert.equal(extractDevice('no id here'), null);
});
