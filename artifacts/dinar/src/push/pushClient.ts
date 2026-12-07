/**
 * G-15 web push client. Dormant unless the server reports push enabled (DINAR_PUSH).
 * - Permission is requested only from a user gesture (enablePushFromUserAction), never on load.
 * - The device token comes from an injected getter (Firebase Messaging getToken in a configured
 *   build); without one nothing is registered.
 * - The registered token is remembered locally so logout can delete it from the account.
 */
import { api } from "../account/Account";

const STORAGE_KEY = "dinar.push.token";
export type TokenGetter = (registration: ServiceWorkerRegistration) => Promise<string | null>;

function remembered(): string | null {
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}
function remember(token: string | null) {
  try { token ? localStorage.setItem(STORAGE_KEY, token) : localStorage.removeItem(STORAGE_KEY); } catch { /* storage blocked */ }
}

export async function pushAvailable(): Promise<boolean> {
  if (typeof window === "undefined" || !("Notification" in window) || !("serviceWorker" in navigator)) return false;
  try {
    const prefs = (await api("/push/preferences", "GET")) as { enabled?: boolean };
    return prefs.enabled === true;
  } catch { return false; }
}

/** Call only from a click handler. Returns the outcome without throwing. */
export async function enablePushFromUserAction(getToken?: TokenGetter): Promise<"ENABLED" | "DENIED" | "UNAVAILABLE"> {
  if (!getToken || !(await pushAvailable())) return "UNAVAILABLE";
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return "DENIED";
  const registration = await navigator.serviceWorker.register("/push-sw.js", { scope: "/" });
  const token = await getToken(registration);
  if (!token) return "UNAVAILABLE";
  await api("/push/tokens", "POST", { token, platform: "WEB" });
  remember(token);
  return "ENABLED";
}

/** Logout: delete this device's token from the account before the session ends. Never blocks logout. */
export async function forgetPushTokenOnLogout(): Promise<void> {
  const token = remembered();
  if (!token) return;
  try { await api("/push/tokens", "DELETE", { token }); } catch { /* best effort */ }
  remember(null);
}
