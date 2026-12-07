import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, markets, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.DINAR_CATALOG_IMPORT;
const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
after(async () => {
  server.close();
  await pool.end();
});
let ip = Math.floor(Math.random() * 20_000);
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.54.${(ip >> 8) & 255}.${ip++ & 255}` },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 51_450_000 + ((Date.now() + process.pid + 67) % 140_000);
let offset = 0;
type Actor = { id: string; cookie: string };
async function register(name: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `G13-${randomUUID().slice(0, 10)}!`;
  const registered = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id as string, cookie: registered.cookie };
}
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const merchant = await register("تاجر الكتالوج");
const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
const upload = (conversationId?: string) =>
  fetch(`${base}/catalog-imports${conversationId ? `?conversationId=${conversationId}` : ""}`, {
    method: "POST",
    headers: { "content-type": "application/pdf", origin: base.replace("/api", ""), cookie: merchant.cookie, "X-Forwarded-For": `198.54.9.${ip++ & 255}`, "x-file-name": "catalog.pdf" },
    body: pdf,
  });
const me = async () => (await request("/auth/me", "GET", undefined, merchant.cookie)).data;

test("G13-1 default OFF: /auth/me says off; every catalog-import route is 404; the PDF body is not read", async () => {
  assert.equal((await me()).catalogImport, false);
  // Off: the raw PDF body type is not accepted at all (refused before routing), never parsed.
  assert.ok([403, 404, 415].includes((await upload()).status));
  assert.equal((await request(`/catalog-imports/${randomUUID()}`, "GET", undefined, merchant.cookie)).status, 404);
  assert.equal((await request(`/catalog-imports/${randomUUID()}/events`, "POST", { type: "APPROVE" }, merchant.cookie)).status, 404);
  assert.equal((await request(`/catalog-imports/${randomUUID()}/items/x/image`, "GET", undefined, merchant.cookie)).status, 404);
});

test("G13-2 ON: /auth/me says on and the routes answer (not 404)", async () => {
  process.env.DINAR_CATALOG_IMPORT = "true";
  try {
    assert.equal((await me()).catalogImport, true);
    const missing = await request(`/catalog-imports/${randomUUID()}`, "GET", undefined, merchant.cookie);
    assert.ok(!(missing.status === 404 && missing.data?.error === "Not found"), `route is live: ${missing.raw}`);
    const res = await upload();
    assert.notEqual(res.status, 404, await res.text());
  } finally {
    delete process.env.DINAR_CATALOG_IMPORT;
  }
});
