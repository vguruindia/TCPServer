import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword, hashToken, createAuth } from '../src/auth.js';
test('password hashing salts each hash and accepts only correct passwords', async () => {
  const a = await hashPassword('test-pass-123'), b = await hashPassword('test-pass-123');
  assert.notEqual(a, b);
  assert.equal(await verifyPassword('test-pass-123', a), true);
  assert.equal(await verifyPassword('incorrect', a), false);
  await assert.rejects(hashPassword('short'));
  assert.equal(await verifyPassword('test-pass-123', 'broken'), false);
});
test('invalid cookies are rejected without database access; valid tokens are hashed before lookup', async () => {
  const calls = [];
  const auth = createAuth({ async query(sql, params) { calls.push(params); return { rows: [{ id: 'id', username: 'admin' }] }; } });
  assert.equal(await auth.session({ headers: {} }), null);
  assert.equal(await auth.session({ headers: { cookie: 'gateway_session=invalid' } }), null);
  assert.equal(calls.length, 0);
  const token = 'a'.repeat(64);
  const current = await auth.session({ headers: { cookie: 'gateway_session='+token } });
  assert.equal(current.username, 'admin');
  assert.equal(calls[0][0], hashToken(token));
  assert.notEqual(calls[0][0], token);
});
