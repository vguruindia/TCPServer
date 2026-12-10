// Runs before the stylesheet so the page never paints in the wrong theme. Same rule as theme.js:
// a saved 'light' or 'dark' wins, otherwise the OS preference. Kept tiny and dependency-free.
(function () {
  var saved = null;
  try { saved = localStorage.getItem('olectra-theme'); } catch (e) { /* storage blocked */ }
  var dark = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches;
  document.documentElement.dataset.theme = saved === 'light' || saved === 'dark' ? saved : dark ? 'dark' : 'light';
})();
