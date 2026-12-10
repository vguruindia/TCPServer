// Light/dark theme choice. A saved choice wins; otherwise the OS preference decides.
// /theme-init.js applies the same rule before first paint.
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

// Wires the toggle buttons. Follows OS changes until the user picks a theme (a toggle this session,
// or a valid saved choice). Never throws on old or missing media-query APIs: a theme problem must not
// stop the rest of the console from loading.
export function setupThemeToggle({ root, buttons, storage, darkQuery }) {
  let chosen = valid(readStored(storage));
  const apply = theme => {
    root.dataset.theme = theme;
    const next = nextTheme(theme);
    for (const button of buttons) {
      button.setAttribute('aria-label', `Switch to ${next} theme`);
      button.title = `Switch to ${next} theme`;
      button.firstElementChild.textContent = next === 'dark' ? '☾' : '☀';
    }
  };
  apply(resolveTheme(readStored(storage), Boolean(darkQuery?.matches)));
  for (const button of buttons) button.onclick = () => {
    const theme = nextTheme(root.dataset.theme);
    writeStored(storage, theme);
    chosen = true;
    apply(theme);
  };
  const onChange = event => { if (!chosen) apply(event.matches ? 'dark' : 'light'); };
  if (darkQuery?.addEventListener) darkQuery.addEventListener('change', onChange);
  else darkQuery?.addListener?.(onChange);
}
