/**
 * Jassim as an app on the home screen (owner request, 12/24). Off by default: build with
 * VITE_JASSIM_APP=true. Off, there is no manifest link and no worker on page load, and a device that
 * had the app's worker goes back to the notifications-only one.
 */
export const installableApp = import.meta.env?.VITE_JASSIM_APP === "true";

const APP_WORKER = "/app-sw.js";
const PUSH_WORKER = "/push-sw.js";
/** A site has one worker: turning notifications on must not replace the app's own. */
export const siteWorker = (app: boolean = installableApp) => (app ? APP_WORKER : PUSH_WORKER);

type InstallPrompt = Event & { prompt(): Promise<unknown>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };
let waiting: InstallPrompt | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((listener) => listener());

export type InstallState = "HIDDEN" | "READY" | "IOS_STEPS";
/** Remembered on this device once Jassim is installed (or the iPhone steps were done), so no install button comes back. */
const INSTALLED_KEY = "jassim-app-installed";
const rememberedInstalled = () => {
  try {
    return window.localStorage.getItem(INSTALLED_KEY) === "1";
  } catch {
    return false;
  }
};
/** Hides every install button on this device for good: after the install, or «أضفته» on an iPhone. */
export function markInstalled(): void {
  try {
    window.localStorage.setItem(INSTALLED_KEY, "1");
  } catch {
    // Private mode: the buttons still hide while this page is open.
  }
  installedNow = true;
  waiting = null;
  changed();
}
let installedNow = false;
/** iPhone and iPad have no install prompt: the person adds the app from the share menu. */
export function installState(input: { app: boolean; standalone: boolean; prompt: boolean; userAgent: string; touchPoints: number; installed?: boolean }): InstallState {
  if (!input.app || input.standalone || input.installed) return "HIDDEN";
  if (input.prompt) return "READY";
  const apple = /iPhone|iPad|iPod/.test(input.userAgent) || (/Macintosh/.test(input.userAgent) && input.touchPoints > 1);
  return apple ? "IOS_STEPS" : "HIDDEN";
}
export const currentInstallState = (): InstallState =>
  typeof window === "undefined"
    ? "HIDDEN"
    : installState({
        app: installableApp,
        standalone: window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true,
        prompt: waiting !== null,
        userAgent: navigator.userAgent,
        touchPoints: navigator.maxTouchPoints,
        installed: installedNow || rememberedInstalled(),
      });
export function onInstallChange(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
/** Call only from a click. */
export async function installApp(): Promise<void> {
  const prompt = waiting;
  if (!prompt) return;
  waiting = null;
  await prompt.prompt();
  const choice = await prompt.userChoice;
  if (choice.outcome === "accepted") markInstalled();
  else changed();
}

/** Run once at start, before the browser may offer the install. */
export function startInstallableApp(): void {
  const workers = "serviceWorker" in navigator ? navigator.serviceWorker : undefined;
  if (!installableApp) {
    if (workers?.controller && new URL(workers.controller.scriptURL).pathname === APP_WORKER) {
      void workers.register(PUSH_WORKER, { scope: "/" }).catch(() => undefined);
      void caches.keys().then((names) => Promise.all(names.filter((name) => name.startsWith("jassim-app-")).map((name) => caches.delete(name)))).catch(() => undefined);
    }
    return;
  }
  document.head.append(Object.assign(document.createElement("link"), { rel: "manifest", href: "/app.webmanifest" }));
  window.addEventListener("beforeinstallprompt", (event) => {
    // Shown from the account page when the person asks, not as a banner over the chat.
    event.preventDefault();
    waiting = event as InstallPrompt;
    changed();
  });
  window.addEventListener("appinstalled", () => markInstalled());
  // Opened from the home-screen icon: installed, so the browser on this device stops offering it too.
  if (window.matchMedia("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true) markInstalled();
  // Registered after the page is ready, so it never competes with the first load.
  const register = () => void workers?.register(APP_WORKER, { scope: "/" }).catch(() => undefined);
  if (document.readyState === "complete") register();
  else window.addEventListener("load", register, { once: true });
}
