/**
 * Publication requirements (owner decision 2026-12-12): a public listing needs a photo uploaded to
 * Jassim. Tests that publish listings upload one through the real path a seller uses
 * (upload-url -> PUT -> complete) and use the returned `/objects/listing-photos/...` path.
 */
import assert from "node:assert/strict";

/** A minimal valid 1x1 PNG. */
export const TEST_PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
    "1f15c4890000000d49444154789c6360000002000154a24f5d0000000049454e44ae426082",
  "hex",
);

/** `apiBase` is the API root including `/api` (as the suites name it). */
export async function uploadListingPhoto(apiBase: string, cookie: string): Promise<string> {
  const headers = { "Content-Type": "application/json", Cookie: cookie, Origin: new URL(apiBase).origin };
  const ticket = await fetch(`${apiBase}/account/listing-photos/upload-url`, {
    method: "POST",
    headers,
    body: JSON.stringify({ size: TEST_PNG.length, contentType: "image/png" }),
  });
  assert.equal(ticket.status, 200, `listing photo upload-url: ${ticket.status}`);
  const { uploadURL, objectPath } = (await ticket.json()) as { uploadURL: string; objectPath: string };
  const put = await fetch(uploadURL, { method: "PUT", headers: { "Content-Type": "image/png" }, body: TEST_PNG });
  assert.equal(put.status, 200, `listing photo PUT: ${put.status}`);
  const done = await fetch(`${apiBase}/account/listing-photos/complete`, {
    method: "POST",
    headers,
    body: JSON.stringify({ objectPath }),
  });
  assert.equal(done.status, 200, `listing photo complete: ${done.status}`);
  return ((await done.json()) as { objectPath: string }).objectPath;
}

/**
 * For fixtures inserted straight into the database as already-published rows: a real stored photo
 * the owner made public (what publication does), so the row is compliant and its image loads.
 */
export async function storedPublicListingPhoto(ownerId: string, name?: string): Promise<string> {
  const { ObjectStorageService } = await import("../src/lib/objectStorage");
  const { randomUUID } = await import("node:crypto");
  const path = `/objects/listing-photos/${ownerId}/${name ?? randomUUID()}.png`;
  const storage = new ObjectStorageService();
  assert.equal(await storage.saveObjectEntityFromBuffer(path, TEST_PNG, "image/png"), true, "fixture photo stored");
  await storage.trySetObjectEntityAclPolicy(path, { owner: ownerId, visibility: "public" });
  return path;
}

/**
 * The fixture seed runs in its own process with its own test object store, so its rows point at
 * photos this process does not have. A browser journey that shows a seeded listing calls this first.
 */
export async function restoreSeededPhotos(): Promise<void> {
  const { db, offers } = await import("@workspace/db");
  const restored = new Set<string>(); // one seller's rows share a photo
  for (const row of await db.select({ sellerId: offers.sellerId, data: offers.data }).from(offers)) {
    const name = /^\/objects\/listing-photos\/[^/]+\/([^/]+)\.png$/u.exec(String((row.data as { imageUrl?: unknown }).imageUrl ?? ""))?.[1];
    if (!name || restored.has(name)) continue;
    restored.add(name);
    await storedPublicListingPhoto(row.sellerId, name);
  }
}

/**
 * Marker a test puts where a seller would attach a photo. Suites that send listing bodies through
 * their own `request(path, method, body, cookie|actor)` helper call `resolveUploadedPhotos` there:
 * every marker is replaced by a NEW photo uploaded by that same caller through the real seller path
 * (upload-url -> PUT -> complete). The server still checks ownership and the publication rules;
 * nothing is bypassed. A request from someone else uploads that someone else's photo, so ownership
 * failures stay observable.
 */
export const UPLOADED_PHOTO = "test-upload:listing-photo";

type SendJson = (path: string, body: unknown) => Promise<unknown>;

function jsonOf(response: unknown): Record<string, unknown> {
  const r = (response ?? {}) as Record<string, unknown>;
  for (const key of ["data", "json", "body"]) {
    const value = r[key];
    if (value && typeof value === "object") return value as Record<string, unknown>;
  }
  for (const key of ["text", "raw", "body"]) {
    const value = r[key];
    if (typeof value === "string") { try { return JSON.parse(value) as Record<string, unknown>; } catch { /* next */ } }
  }
  return r;
}

async function uploadThrough(send: SendJson): Promise<string> {
  const ticket = jsonOf(await send("/account/listing-photos/upload-url", { size: TEST_PNG.length, contentType: "image/png" }));
  assert.ok(typeof ticket.uploadURL === "string" && typeof ticket.objectPath === "string", `listing photo upload-url: ${JSON.stringify(ticket)}`);
  const put = await fetch(ticket.uploadURL as string, { method: "PUT", headers: { "Content-Type": "image/png" }, body: TEST_PNG });
  assert.equal(put.status, 200, `listing photo PUT: ${put.status}`);
  const done = jsonOf(await send("/account/listing-photos/complete", { objectPath: ticket.objectPath }));
  assert.ok(typeof done.objectPath === "string", `listing photo complete: ${JSON.stringify(done)}`);
  return done.objectPath as string;
}

/** Identical resends from the same caller (idempotent retries) carry the same photos. */
const resolvedBodies = new Map<string, unknown>();

export async function resolveUploadedPhotos<T>(body: T, send: SendJson, caller?: unknown): Promise<T> {
  if (body === undefined || body === null || !JSON.stringify(body).includes(UPLOADED_PHOTO)) return body;
  // No session (anonymous or stale request): nothing is uploaded; the server must refuse the request itself.
  if (arguments.length >= 3 && !caller) return body;
  const cacheKey = caller === undefined ? undefined : JSON.stringify([caller, body]);
  if (cacheKey && resolvedBodies.has(cacheKey)) return resolvedBodies.get(cacheKey) as T;
  const walk = async (value: unknown): Promise<unknown> => {
    if (value === UPLOADED_PHOTO) return uploadThrough(send);
    if (Array.isArray(value)) { const out = []; for (const item of value) out.push(await walk(item)); return out; }
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(value)) out[key] = await walk(item);
      return out;
    }
    return value;
  };
  const resolved = (await walk(body)) as T;
  if (cacheKey) resolvedBodies.set(cacheKey, resolved);
  return resolved;
}

/**
 * For suites whose object storage is an in-memory stand-in: serve the presigned PUT locally into
 * that same map, so the real upload-url -> PUT -> complete path (ownership, completion and image
 * signature checks) runs unchanged. No network beyond loopback.
 */
export async function installMemoryUploadEndpoint(
  storage: any,
  stored: Map<string, { bytes: Buffer; contentType: string } & Record<string, unknown>>,
): Promise<() => Promise<void>> {
  const { createServer } = await import("node:http");
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (req.method !== "PUT" || !url.pathname.startsWith("/upload/")) { res.statusCode = 404; res.end(); return; }
      const path = `/objects${decodeURIComponent(url.pathname.slice("/upload".length))}`;
      stored.set(path, { bytes: Buffer.concat(chunks), contentType: String(req.headers["content-type"] ?? ""), created: new Date() });
      res.statusCode = 200;
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const origin = `http://127.0.0.1:${address.port}`;
  storage.getObjectEntityUploadURL = async (objectName: string) => `${origin}/upload/${objectName}`;
  storage.normalizeObjectEntityPath = (raw: string) => {
    if (raw.startsWith("/objects/")) return raw;
    const url = new URL(raw);
    if (url.origin !== origin) throw new Error("unexpected external storage URL in a local test");
    return `/objects${decodeURIComponent(url.pathname.slice("/upload".length))}`;
  };
  return () => new Promise<void>((resolve) => server.close(() => resolve()));
}

/**
 * A Jassim-stored photo path for a listing row a suite inserts directly into the database (no
 * upload: public reads check the stored-photo form; only publication through the create authority
 * validates the object itself).
 */
export const storedFixturePhoto = (ownerId: string) => `/objects/listing-photos/${ownerId}/fixture-seed.png`;
