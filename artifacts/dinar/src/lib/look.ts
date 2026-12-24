/**
 * The neon look (owner request, 12/24): one navy, sky-blue and gold style for the whole site.
 * Presentation only, off by default: build with VITE_JASSIM_LOOK=neon. Off, no rule of it ships.
 */
export const neonLook = import.meta.env?.VITE_JASSIM_LOOK === "neon";

/**
 * The fourth home card, Jassim Connect. Its own switch, because Connect stays hidden before launch
 * (owner decision 12/19) and is shown where the owner asks for it: VITE_JASSIM_HOME_CONNECT=true.
 */
export const homeConnectCard = import.meta.env?.VITE_JASSIM_HOME_CONNECT === "true";

/** Marks the page and loads the look's stylesheet before the first paint. */
export async function applyLook(): Promise<void> {
  if (!neonLook) return;
  document.documentElement.dataset.look = "neon";
  // A stylesheet that fails to load leaves the ordinary look; it must never stop the app.
  await Promise.all([import("../neon.css"), import("../cards.css")]).catch(() => undefined);
}
