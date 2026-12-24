/**
 * G-15 web push client. Dormant unless the server reports push enabled (DINAR_PUSH).
 * - Permission is requested only from a user gesture (enablePushFromUserAction), never on load.
 * - Uses Firebase Web Messaging getToken(messaging, { vapidKey, serviceWorkerRegistration }) when
 *   configured, or an injected TokenGetter in tests.
 * - Subscribes to foreground messages (onMessage) for in-app notification display.
 * - The registered token is remembered locally so logout can delete it from the account.
 */
import { api } from "../account/Account";
import { siteWorker } from "../lib/app-install";

const STORAGE_KEY = "dinar.push.token";
export type TokenGetter = (registration: ServiceWorkerRegistration) => Promise<string | null>;

export type PushDevice = {
  id: string;
  platform: "WEB" | "ANDROID" | "IOS";
  tokenSuffix: string;
  createdAt: string;
  lastSeenAt: string;
};

export type PushClientConfig = {
  enabled: boolean;
  status: "disabled" | "not_configured" | "configured";
  clientConfigured: boolean;
  vapidKey: string | null;
  firebaseConfig: {
    apiKey: string;
    authDomain: string;
    projectId: string;
    messagingSenderId: string;
    appId: string;
  } | null;
};

function remembered(): string | null {
  try { return localStorage.getItem(STORAGE_KEY); } catch { return null; }
}
function remember(token: string | null) {
  try { token ? localStorage.setItem(STORAGE_KEY, token) : localStorage.removeItem(STORAGE_KEY); } catch { /* storage blocked */ }
}

export async function getPushConfig(): Promise<PushClientConfig | null> {
  try {
    return (await api("/push/config", "GET")) as PushClientConfig;
  } catch {
    return null;
  }
}

export async function pushAvailable(): Promise<boolean> {
  if (typeof window === "undefined" || !("Notification" in window) || !("serviceWorker" in navigator)) return false;
  try {
    const prefs = (await api("/push/preferences", "GET")) as { enabled?: boolean };
    return prefs.enabled === true;
  } catch { return false; }
}

async function defaultFirebaseTokenGetter(
  config: PushClientConfig,
  registration: ServiceWorkerRegistration,
): Promise<string | null> {
  if (!config.clientConfigured || !config.firebaseConfig || !config.vapidKey) return null;
  // Static specifiers so Vite bundles the Firebase SDK as a lazy chunk, loaded only after a user action.
  const appMod = await import("firebase/app");
  const msgMod = await import("firebase/messaging");
  if (!(await msgMod.isSupported())) return null;
  const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(config.firebaseConfig);
  const messaging = msgMod.getMessaging(app);
  return msgMod.getToken(messaging, {
    vapidKey: config.vapidKey,
    serviceWorkerRegistration: registration,
  });
}

/** Call only from a click handler. Returns the outcome without throwing. */
export async function enablePushFromUserAction(getToken?: TokenGetter): Promise<"ENABLED" | "DENIED" | "UNAVAILABLE"> {
  if (!(await pushAvailable())) return "UNAVAILABLE";
  const config = getToken ? null : await getPushConfig();
  if (!getToken && (!config || !config.clientConfigured)) return "UNAVAILABLE";
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return "DENIED";
  const registration = await navigator.serviceWorker.register(siteWorker(), { scope: "/" });
  const token = getToken
    ? await getToken(registration)
    : await defaultFirebaseTokenGetter(config!, registration);
  if (!token) return "UNAVAILABLE";
  await api("/push/tokens", "POST", { token, platform: "WEB" });
  remember(token);
  return "ENABLED";
}

export async function listPushDevices(): Promise<PushDevice[]> {
  try {
    const res = (await api("/push/tokens", "GET")) as { devices?: PushDevice[] };
    return Array.isArray(res.devices) ? res.devices : [];
  } catch {
    return [];
  }
}

export async function removePushDevice(id: string): Promise<boolean> {
  try {
    const res = (await api(`/push/tokens/${encodeURIComponent(id)}`, "DELETE")) as { deleted?: boolean };
    return res.deleted === true;
  } catch {
    return false;
  }
}

import { safeDeepLink } from "@workspace/global";

const FOREGROUND_DEDUPE_WINDOW_MS = 5_000;
const recentForegroundKeys = new Map<string, number>();

export type ForegroundPushPayload = {
  title: string;
  body: string;
  link?: string;
  tag?: string;
};

function isDuplicateForeground(payload: ForegroundPushPayload, nowMs = Date.now()): boolean {
  for (const [key, ts] of recentForegroundKeys) {
    if (nowMs - ts > FOREGROUND_DEDUPE_WINDOW_MS) recentForegroundKeys.delete(key);
  }
  const key = payload.tag
    ? `tag:${payload.tag}`
    : `${payload.title}\0${payload.body}\0${payload.link ?? ""}`;
  const prev = recentForegroundKeys.get(key);
  if (prev !== undefined && nowMs - prev <= FOREGROUND_DEDUPE_WINDOW_MS) return true;
  recentForegroundKeys.set(key, nowMs);
  return false;
}

export async function subscribeForegroundPush(
  onNotification: (payload: ForegroundPushPayload) => void,
): Promise<() => void> {
  const config = await getPushConfig();
  if (!config?.enabled || !config.clientConfigured || !config.firebaseConfig) return () => {};

  const emit = (raw: { title?: string; body?: string; link?: string; tag?: string }) => {
    const payload: ForegroundPushPayload = {
      title: raw.title || "جاسم",
      body: raw.body || "",
      link: raw.link ? safeDeepLink(raw.link) : undefined,
      tag: raw.tag,
    };
    if (isDuplicateForeground(payload)) return;
    onNotification(payload);
  };

  const onSwMessage = (event: MessageEvent) => {
    const msg = event.data as { type?: string; payload?: ForegroundPushPayload } | undefined;
    if (msg?.type === "DINAR_PUSH_FOREGROUND" && msg.payload) {
      emit(msg.payload);
    }
  };
  if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", onSwMessage);
  }

  let unsubFcm = () => {};
  try {
    const appMod = await import("firebase/app");
    const msgMod = await import("firebase/messaging");
    if (await msgMod.isSupported()) {
      const app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(config.firebaseConfig);
      const messaging = msgMod.getMessaging(app);
      unsubFcm = msgMod.onMessage(messaging, (payload: { notification?: { title?: string; body?: string }; data?: { link?: string; tag?: string } }) => {
        emit({
          title: payload.notification?.title,
          body: payload.notification?.body,
          link: payload.data?.link,
          tag: payload.data?.tag,
        });
      });
    }
  } catch {
    /* FCM foreground listener unavailable; SW postMessage listener stays active */
  }

  return () => {
    unsubFcm();
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker.removeEventListener("message", onSwMessage);
    }
  };
}

/** Logout: delete this device's token from the account before the session ends. Never blocks logout. */
export async function forgetPushTokenOnLogout(): Promise<void> {
  const token = remembered();
  if (!token) return;
  try { await api("/push/tokens", "DELETE", { token }); } catch { /* best effort */ }
  remember(null);
}
