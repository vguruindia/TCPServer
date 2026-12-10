// Light/dark theme choice. A saved choice wins; otherwise the OS preference decides.
// The inline script in index.html <head> applies the same rule before first paint.
export const THEME_KEY = 'olectra-theme';

const valid = value => value === 'light' || value === 'dark';

export const resolveTheme = (stored, prefersDark) => valid(stored) ? stored : prefersDark ? 'dark' : 'light';
export const nextTheme = theme => theme === 'dark' ? 'light' : 'dark';

// Storage may be missing or throw (privacy modes); the theme then lasts for the page only.
export function readStored(storage) {
  try { return storage?.getItem(THEME_KEY) ?? null; } catch { return null; }
}
export function writeStored(storage, theme) {
  try { storage?.setItem(THEME_KEY, theme); } catch { /* not saved */ }
}
