/*
 * The installed app's service worker: everything push-sw.js does, plus an offline page and the built
 * files kept on the device. One worker owns the site, so notifications and the app share this one.
 * Pages and API answers are never stored: accounts, prices and orders always come from the server.
 */
importScripts("/push-sw.js");
const KEPT = "jassim-app-v1";
const OFFLINE = "/offline.html";
const MAX_FILES = 150;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(KEPT).then((cache) => cache.addAll([OFFLINE, "/brand/app-192.png"])).then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) if (name.startsWith("jassim-app-") && name !== KEPT) await caches.delete(name);
      // The page request starts at once instead of waiting for this worker to wake.
      if (self.registration.navigationPreload) await self.registration.navigationPreload.enable();
      await self.clients.claim();
    })(),
  );
});

async function page(event) {
  try {
    return (await event.preloadResponse) || (await fetch(event.request));
  } catch {
    return (await caches.match(OFFLINE)) || Response.error();
  }
}

// Files under /assets/ carry their content's hash in the name, so a kept copy is never out of date.
async function builtFile(event) {
  const cache = await caches.open(KEPT);
  const kept = await cache.match(event.request);
  if (kept) return kept;
  const response = await fetch(event.request);
  if (response.status === 200 && !(response.headers.get("content-type") || "").includes("text/html")) {
    const copy = response.clone();
    event.waitUntil(
      (async () => {
        await cache.put(event.request, copy);
        const files = (await cache.keys()).filter((request) => new URL(request.url).pathname.startsWith("/assets/"));
        for (const old of files.slice(0, Math.max(0, files.length - MAX_FILES))) await cache.delete(old);
      })().catch(() => undefined),
    );
  }
  return response;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/")) return;
  if (request.mode === "navigate") event.respondWith(page(event));
  else if (url.pathname.startsWith("/assets/") && !request.headers.has("range")) event.respondWith(builtFile(event));
  else if (url.pathname === "/brand/app-192.png") event.respondWith(fetch(request).catch(async () => (await caches.match(request)) || Response.error()));
});
