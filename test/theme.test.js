import test from 'node:test';
import assert from 'node:assert/strict';
import { THEME_KEY, resolveTheme, nextTheme, readStored, writeStored } from '../public/theme.js';

test('a saved light or dark choice wins over the OS preference', () => {
  assert.equal(resolveTheme('dark', false), 'dark');
  assert.equal(resolveTheme('light', true), 'light');
});
test('without a valid saved choice the OS preference decides', () => {
  assert.equal(resolveTheme(null, true), 'dark');
  assert.equal(resolveTheme(null, false), 'light');
  assert.equal(resolveTheme('purple', false), 'light');
  assert.equal(resolveTheme('purple', true), 'dark');
});
test('the toggle flips between light and dark', () => {
  assert.equal(nextTheme('light'), 'dark');
  assert.equal(nextTheme('dark'), 'light');
});
test('storage reads and writes the theme key', () => {
  const data = new Map();
  const storage = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  assert.equal(readStored(storage), null);
  writeStored(storage, 'dark');
  assert.equal(data.get(THEME_KEY), 'dark');
  assert.equal(readStored(storage), 'dark');
  assert.equal(THEME_KEY, 'olectra-theme');
});
test('blocked storage does not break theme selection', () => {
  const blocked = { getItem() { throw new Error('SecurityError'); }, setItem() { throw new Error('QuotaExceededError'); } };
  assert.equal(readStored(blocked), null);
  assert.doesNotThrow(() => writeStored(blocked, 'dark'));
  assert.equal(readStored(undefined), null);
  assert.doesNotThrow(() => writeStored(undefined, 'dark'));
});
