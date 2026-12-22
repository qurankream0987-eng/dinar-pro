/* G-15 push service worker: background notifications. Links are app paths only. */
importScripts("/push-links.js");
const safeLink = (link) =>
  self.JassimPushLinks && typeof self.JassimPushLinks.safePushLink === "function"
    ? self.JassimPushLinks.safePushLink(link)
    : "/ai";

self.addEventListener("push", (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { payload = {}; }
  const n = payload.notification || {};
  const data = payload.data || {};
  const title = typeof n.title === "string" ? n.title.slice(0, 80) : "جاسم";
  const body = typeof n.body === "string" ? n.body.slice(0, 160) : "";
  const link = safeLink(data.link);
  const tag = typeof data.tag === "string" && data.tag.length <= 120 ? data.tag : undefined;

  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      const visible = list.filter(
        (c) => c.url.startsWith(self.location.origin) && (c.visibilityState === "visible" || c.focused === true),
      );
      if (visible.length > 0) {
        // App is open in foreground: deliver once via postMessage and suppress OS banner.
        for (const client of visible) {
          client.postMessage({ type: "DINAR_PUSH_FOREGROUND", payload: { title, body, link, tag } });
        }
        return;
      }
      return self.registration.showNotification(title, {
        body,
        icon: "/brand-mark-192.webp",
        data: { link },
        ...(tag ? { tag } : {}),
        dir: "rtl",
        lang: "ar",
      });
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(safeLink(event.notification.data && event.notification.data.link), self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) if (c.url.startsWith(self.location.origin)) { c.navigate(url); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
