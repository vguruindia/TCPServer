# Olectra Brand Reskin + Light/Dark Theme Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restyle the gateway console with Olectra's brand (blue, Proxima Nova, logo) and add a light/dark theme switch.

**Architecture:** All colours in `public/styles.css` become CSS custom properties with a light set on `:root` and a dark set on `:root[data-theme=dark]`. A tiny classic script in `<head>` sets `data-theme` before first paint; `public/theme.js` (ES module) holds the pure theme logic used by `app.js` and the tests. Brand files used by the page are copied from `BG/` into `public/brand/`.

**Tech Stack:** Plain HTML/CSS/ES modules, Express static serving, `node:test`. `sharp` used once from the scratchpad (not a project dependency) to compress the bus photo.

**Spec:** `docs/superpowers/specs/2026-12-10-brand-reskin-design.md`

## Global Constraints

- Brand blue `#2B5BA1`; derived shades only.
- Proxima Nova Regular (400), Semibold (600), Bold (700); fallback `ui-sans-serif, system-ui, sans-serif`.
- Text contrast ≥ 4.5:1, UI/non-text contrast ≥ 3:1 (WCAG AA), in both themes.
- No changes in `src/`; no layout or navigation restructuring.
- Theme stored in `localStorage` key `olectra-theme`, values `light` | `dark`; absent → follow `prefers-color-scheme`.
- `BG/` stays out of git.

## Review Focus

- `localStorage` unavailable or throwing (privacy mode): theme still follows the OS and the toggle still works for the session.
- Stored value that is neither `light` nor `dark`: ignored, OS preference used.
- OS theme changes while the user has made no choice: page follows it live.
- Status chips, error text and table text on dark surfaces: readable (covered by the contrast test token pairs).
- White logo on the navy sidebar and blue logo on the light login card: correct variant in each theme.

---

### Task 1: Theme logic

**Files:**
- Create: `public/theme.js`
- Test: `test/theme.test.js`

**Interfaces:**
- Produces: `THEME_KEY = 'olectra-theme'`; `resolveTheme(stored: string|null, prefersDark: boolean): 'light'|'dark'`; `nextTheme(theme: 'light'|'dark'): 'light'|'dark'`; `readStored(storage): string|null` and `writeStored(storage, theme): void`, both swallowing storage exceptions.

- [ ] **Step 1: Write failing tests** — `resolveTheme('dark', false) === 'dark'`, `resolveTheme('light', true) === 'light'`, `resolveTheme(null, true) === 'dark'`, `resolveTheme('purple', false) === 'light'`; `nextTheme('light') === 'dark'` and back; `readStored` returns `null` and `writeStored` does not throw when `getItem`/`setItem` throw.
- [ ] **Step 2: Run** `node --test test/theme.test.js` — expect FAIL (module missing).
- [ ] **Step 3: Implement** `public/theme.js` with the interfaces above.
- [ ] **Step 4: Run** `node --test test/theme.test.js` — expect PASS.
- [ ] **Step 5: Commit** `Add theme selection logic`.

### Task 2: Colour tokens and both themes

**Files:**
- Modify: `public/styles.css` (whole file)
- Test: `test/theme-contrast.test.js`

**Interfaces:**
- Produces CSS variables used everywhere (names fixed): `--bg, --surface, --surface-2, --border, --text, --text-muted, --text-faint, --primary, --primary-hover, --on-primary, --accent-text, --focus, --sidebar, --sidebar-text, --sidebar-active-bg, --sidebar-active-text, --ok-bg, --ok-text, --warn-bg, --warn-text, --bad-bg, --bad-text, --muted-chip-bg, --muted-chip-text, --online, --chart`.
- Light `--primary: #2B5BA1`; dark theme uses a lighter brand-blue tint for `--accent-text` and `--chart`.

- [ ] **Step 1: Write failing test** — read `public/styles.css`, extract the `:root{…}` and `:root[data-theme=dark]{…}` declaration blocks, compute WCAG relative-luminance contrast, and assert for each theme: ≥ 4.5 for `text/surface, text/bg, text-muted/surface, accent-text/surface, on-primary/primary, sidebar-text/sidebar, sidebar-active-text/sidebar-active-bg, ok-text/ok-bg, warn-text/warn-bg, bad-text/bad-bg, muted-chip-text/muted-chip-bg`; ≥ 3 for `focus/surface, online/surface, chart/surface, primary/surface`. Also assert no hex colour literal remains in `styles.css` outside those two blocks.
- [ ] **Step 2: Run** `node --test test/theme-contrast.test.js` — expect FAIL.
- [ ] **Step 3: Rewrite `styles.css`** — define both token blocks, replace every colour literal with a token, set `color-scheme: light` / `dark` per theme, switch font-family to `"Proxima Nova", ui-sans-serif, system-ui, sans-serif`. Keep selectors and layout rules as they are.
- [ ] **Step 4: Run** `npm test` — expect all PASS.
- [ ] **Step 5: Commit** `Move console colours to light and dark brand tokens`.

### Task 3: Brand assets, toggle and login page

**Files:**
- Create: `public/brand/` — `olectra-icon.svg`, `olectra-icon-white.svg` (fill `#ffffff`), `olectra-logo.svg`, `olectra-logo-white.svg`, `ProximaNova-Regular.ttf`, `ProximaNova-Semibold.ttf`, `ProximaNova-Bold.ttf`, `x2-bus.webp` (from `X2 - 2.png`: trimmed, max 900 px wide, quality 80)
- Modify: `public/index.html`, `public/styles.css` (`@font-face`, logo, toggle, login layout), `public/app.js` (toggle wiring), `.gitignore` (add `BG/`)
- Test: `test/theme.test.js` (static check)

**Interfaces:**
- Consumes: Task 1 `THEME_KEY, resolveTheme, nextTheme, readStored, writeStored`; Task 2 tokens.
- Head script (inline, classic, before the stylesheet): sets `document.documentElement.dataset.theme` from storage/OS using the same rules as `resolveTheme`.
- Toggle buttons: `#theme-toggle` (header, next to `#logout`) and `#login-theme-toggle`; `aria-label` "Switch to dark theme" / "Switch to light theme" reflecting the next theme; ☾ / ☀ glyph.

- [ ] **Step 1: Write failing test** — in `test/theme.test.js`, read `public/index.html` and assert: inline head script appears before `styles.css` link and references `olectra-theme`; `#theme-toggle` and `#login-theme-toggle` exist; `<link rel="icon" href="/brand/olectra-icon.svg">`; no `class="brandmark">O<` placeholder remains; every `/brand/…` path referenced in `index.html` and `styles.css` exists on disk.
- [ ] **Step 2: Run** `node --test test/theme.test.js` — expect FAIL.
- [ ] **Step 3: Copy and prepare assets** — fonts and SVGs from `BG/` (ignore `__MACOSX`); white variants by replacing `#2b5ba1` fill; webp via `npx sharp-cli` (or a one-off script) run from the scratchpad.
- [ ] **Step 4: Update `index.html`** — head script, favicon, sidebar icon + "OLECTRA / IoT PLATFORM" text using the white icon, header toggle; login page as two columns (form with blue wordmark left; brand-blue panel with the bus photo right, hidden below 720 px) with its own toggle.
- [ ] **Step 5: Wire toggle in `app.js`** — on click: `nextTheme`, set `data-theme`, `writeStored`, update both buttons' labels; listen to `matchMedia('(prefers-color-scheme: dark)')` changes and apply them only while `readStored` returns `null`.
- [ ] **Step 6: Run** `npm test` — expect all PASS.
- [ ] **Step 7: Verify rendering** — serve `public/` statically from the scratchpad and screenshot the login page and the console shell in both themes with a headless browser (`npx playwright`), if one can be installed; otherwise state that visual checks were not done. Reload keeps the choice; no flash on reload in dark.
- [ ] **Step 8: Commit** `Apply Olectra brand assets and theme toggle`.
