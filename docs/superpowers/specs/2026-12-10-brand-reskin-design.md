# Olectra brand reskin + light/dark theme — design

**Status:** awaiting approval · 2026-12-10

## Intent
Make the gateway console look like an Olectra product, using the brand assets in `BG/`, and let each user switch between a light and a dark theme. Cosmetic only: no behaviour, API or data changes.

## Goals
- Brand colour, typeface and logo applied across the console and the login page.
- Light and dark themes, switchable from the top bar and the login page.
- Both themes readable: text and status colours meet WCAG AA contrast.

## Non-goals
- No layout or navigation restructuring, no new pages, no changes in `src/`.
- Theme choice is not stored per user account (no database or API work).
- Vehicle photos are not used on working pages.

## Constraints
- `BG/` holds assets only, no written guideline: the only brand colour is `#2B5BA1` (from the logo SVG); secondary colours are derived from it.
- Typeface: Proxima Nova. The user confirmed the licence covers web use.
- All styling lives in `public/styles.css` and `public/index.html`; `public/app.js` contains no hard-coded colours.

## Approaches
1. **Colour variables with a light and a dark set (chosen).** Replace hard-coded colours in `styles.css` with CSS custom properties defined once for `:root` (light) and once for `[data-theme=dark]`. A single stylesheet, so later style changes are made once.
2. Two separate stylesheets swapped at runtime: rejected, every change would be made twice.
3. Adopting a UI framework: rejected, a rewrite of a working page for a colour change.

## Design
- **Theme selection:** first visit follows the OS setting (`prefers-color-scheme`); a sun/moon button in the header (next to Sign out) and on the login page toggles it; the choice is saved in `localStorage`. A small inline script in `<head>` sets `data-theme` before first paint, so there is no flash of the wrong theme.
- **Colours:** brand blue `#2B5BA1` for primary buttons, active navigation, focus rings, links and the traffic chart. Light theme: white panels on a light grey-blue background, deep navy-blue sidebar. Dark theme: dark blue-grey surfaces, a lighter tint of the brand blue for text-level accents so it stays readable. Status colours (green online/OK, amber warning, red error) kept and tuned per theme.
- **Typeface:** Proxima Nova served from `public/` via `@font-face`: Regular, Semibold and Bold (plus Light if headings need it); system sans-serif fallback.
- **Logo:** the Olectra icon replaces the placeholder "O" in the sidebar; the full wordmark on the login page. Both as SVG, white/blue variants per theme as needed. Favicon from the icon.
- **Login page:** brand wordmark, sign-in form, and one X2 bus photo, compressed for web.
- **Assets:** only the files used are copied into `public/brand/`; `BG/` itself (source files, `.ai`/`.eps`, `__MACOSX`) stays out of the repo via `.gitignore`.

## Left to the builder
- Exact derived shades, as long as they meet contrast.
- Font file format (`.ttf` as supplied, or converted to `.woff2` if a converter is available) and image compression method.
- Theme toggle icon and its accessible label.
