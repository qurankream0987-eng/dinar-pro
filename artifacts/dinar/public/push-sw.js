/* G-15 push service worker: background notifications. Links are app paths only. */
const SAFE = /^(?:\/account|\/offers\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\/ai\?openSurface=deals(?:&inquiryId=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?)$/;
const safeLink = (link) => (typeof link === "string" && SAFE.test(link) ? link : "/");
self.addEventListener("push", (event) => {
  let payload = {};
  try { payload = event.data ? event.data.json() : {}; } catch { payload = {}; }
  const n = payload.notification || {};
  const data = payload.data || {};
  event.waitUntil(self.registration.showNotification(typeof n.title === "string" ? n.title.slice(0, 80) : "جاسم", {
    body: typeof n.body === "string" ? n.body.slice(0, 160) : "",
    icon: "/brand-mark-192.webp",
    data: { link: safeLink(data.link) },
    dir: "rtl",
    lang: "ar",
  }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = new URL(safeLink(event.notification.data && event.notification.data.link), self.location.origin).href;
  event.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    for (const c of list) if (c.url.startsWith(self.location.origin)) { c.navigate(url); return c.focus(); }
    return self.clients.openWindow(url);
  }));
});
