import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { THEME_KEY, resolveTheme, nextTheme, readStored, writeStored, setupThemeToggle } from '../public/theme.js';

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

const read = path => readFileSync(new URL(`../public/${path}`, import.meta.url), 'utf8');

test('page sets the theme before the stylesheet loads, so there is no flash', () => {
  // The server's CSP (script-src 'self') blocks inline scripts, so this is a small blocking file.
  const html = read('index.html');
  const script = html.indexOf('<script src="/theme-init.js"></script>');
  assert.ok(script > -1 && script < html.indexOf('styles.css'), 'theme-init.js precedes the stylesheet, without defer or module');
  assert.match(read('theme-init.js'), /olectra-theme/);
});
test('theme toggles, favicon and brand logo are in the page', () => {
  const html = read('index.html');
  assert.match(html, /id="theme-toggle"/);
  assert.match(html, /id="login-theme-toggle"/);
  assert.match(html, /<link rel="icon" href="\/brand\/olectra-icon\.svg"/);
  assert.doesNotMatch(html, /class="brandmark">O</);
});
test('every brand file the page and stylesheet reference exists', () => {
  const refs = [...(read('index.html') + read('styles.css')).matchAll(/\/brand\/[\w.-]+/g)].map(m => m[0]);
  assert.ok(refs.length >= 5, `found ${refs.length} brand references`);
  for (const ref of new Set(refs)) assert.ok(existsSync(new URL(`../public${ref}`, import.meta.url)), ref);
});
test('login shows the white logo in the dark theme and the blue one in the light theme', () => {
  const html = read('index.html'), css = read('styles.css');
  const login = html.slice(html.indexOf('<section id="login"'), html.indexOf('</section>'));
  assert.match(login, /class="login-logo logo-on-light" src="\/brand\/olectra-logo\.svg"/);
  assert.match(login, /class="login-logo logo-on-dark" src="\/brand\/olectra-logo-white\.svg"/);
  assert.match(css, /:root\[data-theme=dark\] \.logo-on-light\{display:none\}/);
  assert.match(css, /:root:not\(\[data-theme=dark\]\) \.logo-on-dark\{display:none\}/);
});

// Fakes for setupThemeToggle: a root element, two toggle buttons and a media query.
function fakes({ stored = null, dark = false, legacyQuery = false } = {}) {
  const data = new Map(stored === null ? [] : [[THEME_KEY, stored]]);
  const storage = { getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
  const root = { dataset: {} };
  const button = () => ({ attrs: {}, title: '', firstElementChild: { textContent: '' }, setAttribute(k, v) { this.attrs[k] = v; } });
  const buttons = [button(), button()];
  const listeners = [];
  const darkQuery = { matches: dark };
  if (legacyQuery) darkQuery.addListener = fn => listeners.push(fn); else darkQuery.addEventListener = (type, fn) => listeners.push(fn);
  const osChange = matches => listeners.forEach(fn => fn({ matches }));
  return { data, storage, root, buttons, darkQuery, osChange };
}
test('toggle setup applies the resolved theme and labels both buttons with the next theme', () => {
  const f = fakes({ dark: true });
  setupThemeToggle(f);
  assert.equal(f.root.dataset.theme, 'dark');
  for (const b of f.buttons) { assert.equal(b.attrs['aria-label'], 'Switch to light theme'); assert.equal(b.firstElementChild.textContent, '☀'); }
});
test('clicking a toggle switches, saves, and stops following the OS', () => {
  const f = fakes();
  setupThemeToggle(f);
  f.buttons[1].onclick();
  assert.equal(f.root.dataset.theme, 'dark');
  assert.equal(f.data.get(THEME_KEY), 'dark');
  f.osChange(false);
  assert.equal(f.root.dataset.theme, 'dark');
});
test('an invalid saved value still follows OS changes live', () => {
  const f = fakes({ stored: 'auto' });
  setupThemeToggle(f);
  assert.equal(f.root.dataset.theme, 'light');
  f.osChange(true);
  assert.equal(f.root.dataset.theme, 'dark');
});
test('a media query with only the old addListener API works, and a missing one does not throw', () => {
  const f = fakes({ legacyQuery: true });
  setupThemeToggle(f);
  f.osChange(true);
  assert.equal(f.root.dataset.theme, 'dark');
  const g = fakes();
  assert.doesNotThrow(() => setupThemeToggle({ ...g, darkQuery: undefined }));
  assert.equal(g.root.dataset.theme, 'light');
});
test('brand SVGs colour their paths with attributes, not a <style> block the CSP could block', () => {
  for (const name of ['olectra-logo', 'olectra-logo-white', 'olectra-icon', 'olectra-icon-white']) {
    const svg = read(`brand/${name}.svg`);
    assert.doesNotMatch(svg, /<style/, name);
    const paths = svg.match(/<path\b[^>]*>/g) ?? [];
    assert.ok(paths.length > 0 && paths.every(p => /fill="#(2b5ba1|ffffff)"/.test(p)), name);
  }
});
