// Runs before the first paint, so that a light page does not flash dark.
try {
  document.documentElement.dataset.theme = localStorage.getItem("tvh.theme") || "dark";
} catch {
  // Storage is switched off: the page stays dark.
}
