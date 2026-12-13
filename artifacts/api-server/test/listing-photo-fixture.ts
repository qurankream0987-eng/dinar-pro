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
