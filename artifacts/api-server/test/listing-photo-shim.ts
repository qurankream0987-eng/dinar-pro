/**
 * Stage 0 fixture conversion (publication rules, owner decision 2026-12-12).
 *
 * Older suites publish listings with a placeholder image on `https://images.example.test/...`. Under
 * the publication rules such an external image may still be shown, but a public listing also needs
 * at least one photo uploaded to Jassim. Import this module FIRST in such a suite (before
 * "../src/app"): every listing write the suite sends over HTTP whose body names a placeholder image
 * gets one real photo uploaded through the seller's own path (upload-url → PUT → complete, see
 * listing-photo-fixture.ts) with the same session cookie, appended to `imageUrls`. Nothing else in
 * the request changes: the placeholder stays the main image, so the suite's own assertions on it
 * keep their meaning. Price and phone rules are NOT relaxed or filled in here.
 *
 * It also starts the loopback object storage (local-object-storage.ts) the upload needs; the server
 * does not keep the process alive, so suites that never close it still exit.
 */
import { localObjectStorage } from "./local-object-storage";
import { TEST_PNG } from "./listing-photo-fixture";

const PLACEHOLDER = /^https:\/\/images\.example\.test\//u;
const LISTING_WRITE = /\/api\/(?:listings(?:\/[^/?#]+)?|account\/listings(?:\/[^/?#]+)?|business(?:es)?\/[^?#]*\/(?:catalog|listings)[^?#]*)(?:[?#].*)?$/u;
/** The listing authority accepts at most four images (main + three). */
const MAX_EXTRA_IMAGES = 3;
const originalFetch: typeof fetch = globalThis.fetch.bind(globalThis);
// A retried write (same session, same body: an idempotent publish) gets the same photo, so its
// publish fingerprint is unchanged.
const uploaded = new Map<string, Promise<string | undefined>>();

function headerValue(headers: HeadersInit | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  if (Array.isArray(headers)) return headers.find(([key]) => key.toLowerCase() === name)?.[1];
  const record = headers as Record<string, string>;
  const key = Object.keys(record).find((candidate) => candidate.toLowerCase() === name);
  return key ? record[key] : undefined;
}

async function uploadFor(origin: string, cookie: string): Promise<string | undefined> {
  const headers = { "Content-Type": "application/json", Cookie: cookie, Origin: origin };
  const ticket = await originalFetch(`${origin}/api/account/listing-photos/upload-url`, { method: "POST", headers, body: JSON.stringify({ size: TEST_PNG.length, contentType: "image/png" }) });
  if (ticket.status !== 200) return void console.warn(`listing-photo-shim: upload-url ${ticket.status} ${(await ticket.text()).slice(0, 200)}`);
  const { uploadURL, objectPath } = (await ticket.json()) as { uploadURL: string; objectPath: string };
  const put = await originalFetch(uploadURL, { method: "PUT", headers: { "Content-Type": "image/png" }, body: TEST_PNG });
  if (put.status !== 200) return void console.warn(`listing-photo-shim: PUT ${put.status}`);
  const done = await originalFetch(`${origin}/api/account/listing-photos/complete`, { method: "POST", headers, body: JSON.stringify({ objectPath }) });
  if (done.status !== 200) return void console.warn(`listing-photo-shim: complete ${done.status} ${(await done.text()).slice(0, 200)}`);
  return ((await done.json()) as { objectPath: string }).objectPath;
}

/** Objects in the body that carry a placeholder main or extra image. */
function placeholderListings(value: unknown, found: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(value)) for (const item of value) placeholderListings(item, found);
  else if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const images = [record.imageUrl, ...(Array.isArray(record.imageUrls) ? record.imageUrls : [])];
    const stored = images.some((image) => typeof image === "string" && image.startsWith("/objects/listing-photos/"));
    if (!stored && images.some((image) => typeof image === "string" && PLACEHOLDER.test(image))) found.push(record);
    else for (const child of Object.values(record)) placeholderListings(child, found);
  }
  return found;
}

globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
  const cookie = headerValue(init?.headers, "cookie");
  if (
    (method === "POST" || method === "PATCH" || method === "PUT") &&
    cookie &&
    typeof init?.body === "string" &&
    init.body.includes("images.example.test") &&
    LISTING_WRITE.test(new URL(url).pathname)
  ) {
    let body: unknown;
    try { body = JSON.parse(init.body); } catch { body = undefined; }
    const targets = body ? placeholderListings(body) : [];
    if (targets.length) {
      const origin = new URL(url).origin;
      for (const [index, target] of targets.entries()) {
        const key = `${cookie}\u0000${method} ${new URL(url).pathname}\u0000${init.body}\u0000${index}`;
        // The in-flight upload is shared, so two concurrent identical publishes send one body.
        if (!uploaded.has(key)) uploaded.set(key, uploadFor(origin, cookie));
        const photo = await uploaded.get(key);
        if (!photo) continue;
        const extra = Array.isArray(target.imageUrls) ? [...(target.imageUrls as unknown[])] : [];
        // Keep the suite's image count where it can: the last placeholder extra becomes the stored
        // photo; otherwise the stored photo is added.
        const lastPlaceholder = extra.map((image) => typeof image === "string" && PLACEHOLDER.test(image)).lastIndexOf(true);
        if (lastPlaceholder >= 0) extra[lastPlaceholder] = photo;
        else {
          if (extra.length >= MAX_EXTRA_IMAGES) extra.splice(MAX_EXTRA_IMAGES - 1);
          extra.push(photo);
        }
        target.imageUrls = extra;
      }
      init = { ...init, body: JSON.stringify(body) };
    }
  }
  return originalFetch(input as RequestInfo, init);
}) as typeof fetch;

// Suites that never close the storage still exit: the loopback server does not keep the process alive.
localObjectStorage?.unref();
