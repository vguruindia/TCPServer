import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
const LIGHT = /(?:^|\})\s*:root\s*\{([^}]*)\}/;
const DARK = /:root\[data-theme=dark\]\s*\{([^}]*)\}/;

function tokens(block) {
  const out = {};
  for (const [, name, value] of block.matchAll(/--([\w-]+)\s*:\s*([^;]+)/g)) out[name] = value.trim();
  return out;
}
const themes = { light: tokens(css.match(LIGHT)?.[1] ?? ''), dark: tokens(css.match(DARK)?.[1] ?? '') };

function luminance(hex) {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  assert.ok(m, `expected a #rrggbb colour, got ${hex}`);
  const [r, g, b] = [0, 2, 4].map(i => parseInt(m[1].slice(i, i + 2), 16) / 255)
    .map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const contrast = (a, b) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

// WCAG AA: text 4.5:1, non-text UI 3:1.
const TEXT = [['text', 'surface'], ['text', 'bg'], ['text-muted', 'surface'], ['text-muted', 'surface-2'], ['text-faint', 'surface'],
  ['text-faint', 'surface-2'], ['accent-text', 'surface'], ['on-primary', 'primary'], ['on-danger', 'danger'],
  ['sidebar-text', 'sidebar'], ['sidebar-faint', 'sidebar'], ['sidebar-active-text', 'sidebar-active-bg'], ['ok-text', 'ok-bg'],
  ['warn-text', 'warn-bg'], ['bad-text', 'bad-bg'], ['muted-chip-text', 'muted-chip-bg'], ['hero-text', 'hero-bg']];
const UI = [['focus', 'surface'], ['online', 'surface'], ['chart', 'surface'], ['primary', 'surface']];

for (const [name, t] of Object.entries(themes)) {
  test(`${name} theme defines every token the light theme defines`, () => {
    assert.ok(Object.keys(themes.light).length > 20, 'light token block found');
    assert.deepEqual(Object.keys(t).sort(), Object.keys(themes.light).sort());
  });
  test(`${name} theme text meets 4.5:1 and UI colours 3:1`, () => {
    for (const [fg, bg] of TEXT) assert.ok(contrast(t[fg], t[bg]) >= 4.5, `${fg} on ${bg}: ${contrast(t[fg], t[bg]).toFixed(2)}`);
    for (const [fg, bg] of UI) assert.ok(contrast(t[fg], t[bg]) >= 3, `${fg} on ${bg}: ${contrast(t[fg], t[bg]).toFixed(2)}`);
  });
}
test('light theme primary is the brand blue', () => assert.equal(themes.light.primary.toLowerCase(), '#2b5ba1'));
test('no colour literal outside the two token blocks', () => {
  const rest = css.replace(LIGHT, '}').replace(DARK, '');
  assert.deepEqual(rest.match(/[:\s,(]#[0-9a-f]{3,8}\b/gi) ?? [], []);
  assert.deepEqual(rest.match(/rgba?\(/gi) ?? [], []);
  assert.deepEqual(rest.match(/[:\s](white|black)(?![-\w])/gi) ?? [], []);
});
