const SEEN = "jassim-splash-seen";
/** Long enough to be seen as a picture, not a flicker. */
const SHOWN_MS = 900;

/** Takes the opening picture of index.html away once the app is drawn: at once when this tab has already shown it. */
export function endSplash() {
  const splash = document.getElementById("jassim-splash");
  if (!splash) return;
  let seen = false;
  try {
    seen = sessionStorage.getItem(SEEN) === "1";
    sessionStorage.setItem(SEEN, "1");
  } catch { /* Storage can be switched off: the picture then shows on every load. */ }
  window.setTimeout(() => {
    splash.classList.add("is-done");
    window.setTimeout(() => splash.remove(), 300);
  }, seen ? 0 : Math.max(0, SHOWN_MS - performance.now()));
}
