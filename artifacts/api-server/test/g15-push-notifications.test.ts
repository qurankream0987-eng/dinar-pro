import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, markets, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.DINAR_PUSH;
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
const phoneBase = 51_450_000 + ((Date.now() + process.pid + 89) % 140_000);
let offset = 0;
type Actor = { id: string; cookie: string };
async function register(name: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `G15-${randomUUID().slice(0, 10)}!`;
  const registered = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id as string, cookie: registered.cookie };
}
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const { db: _db } = await import("@workspace/db");
const { pushTokens, pushPreferences } = await import("@workspace/db");
const { sendPushForNotification, PUSH_DEVICE_CAP, safeDeepLink } = await import("../src/lib/push");
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const tok = (label: string) => `fcm-${label}-${randomUUID()}-${"x".repeat(20)}`;
const ownTokens = async (userId: string) => (await _db.select({ token: pushTokens.token }).from(pushTokens).where(eq(pushTokens.userId, userId))).map((r) => r.token);
const on = () => { process.env.DINAR_PUSH = "true"; };
const off = () => { delete process.env.DINAR_PUSH; };
function mockTransport(invalid: string[] = []) {
  const calls: Array<{ tokens: string[]; message: any }> = [];
  return { calls, transport: { async send(tokens: string[], message: any) { calls.push({ tokens, message }); return { sent: tokens.length - invalid.length, invalidTokens: invalid }; } } };
}
const a = await register("صاحب الجهاز أ");
const b = await register("صاحب الجهاز ب");

test("G15-1 default OFF: register/preferences refuse (404 PUSH_DISABLED), send is DISABLED without any DB read, readiness says disabled", async () => {
  off();
  const res = await request("/push/tokens", "POST", { token: tok("off"), platform: "WEB" }, a.cookie);
  assert.equal(res.status, 404, res.raw);
  assert.equal(res.data.code, "PUSH_DISABLED");
  assert.equal((await request("/push/preferences", "PUT", { LISTINGS: false }, a.cookie)).status, 404);
  const { calls, transport } = mockTransport();
  assert.deepEqual(await sendPushForNotification({ recipientId: a.id, templateKey: "OFFER_PUBLISHED", data: { listingId: randomUUID() } }, { transport }), { status: "DISABLED" });
  assert.equal(calls.length, 0);
  const ready = (await request("/readyz")).data;
  assert.equal(ready?.checks?.push, "disabled", JSON.stringify(ready));
  assert.equal((await ownTokens(a.id)).length, 0);
});

test("G15-2 auth + validation: anonymous 401; bad platform / short token 400", async () => {
  on();
  try {
    assert.equal((await request("/push/tokens", "POST", { token: tok("anon"), platform: "WEB" })).status, 401);
    assert.equal((await request("/push/tokens", "POST", { token: tok("p"), platform: "DESKTOP" }, a.cookie)).status, 400);
    assert.equal((await request("/push/tokens", "POST", { token: "short", platform: "WEB" }, a.cookie)).status, 400);
    assert.equal((await request("/push/tokens", "POST", { token: "has space ".repeat(4), platform: "WEB" }, a.cookie)).status, 400);
  } finally { off(); }
});

test("G15-3 ownership isolation: B cannot delete A's token; re-registering a device under B moves it; device cap keeps the newest", async () => {
  on();
  try {
    const ta = tok("a");
    assert.equal((await request("/push/tokens", "POST", { token: ta, platform: "WEB" }, a.cookie)).status, 200);
    const stranger = await request("/push/tokens", "DELETE", { token: ta }, b.cookie);
    assert.deepEqual(stranger.data, { deleted: false });
    assert.deepEqual(await ownTokens(a.id), [ta]);
    // Same physical device signs in as B: the token now belongs to B only.
    assert.equal((await request("/push/tokens", "POST", { token: ta, platform: "WEB" }, b.cookie)).status, 200);
    assert.deepEqual(await ownTokens(a.id), []);
    assert.deepEqual(await ownTokens(b.id), [ta]);
    // Logout path: the owner deletes its own token.
    assert.deepEqual((await request("/push/tokens", "DELETE", { token: ta }, b.cookie)).data, { deleted: true });
    assert.deepEqual(await ownTokens(b.id), []);
    // Device cap.
    const many = Array.from({ length: PUSH_DEVICE_CAP + 2 }, (_, i) => tok(`cap${i}`));
    for (const t of many) assert.equal((await request("/push/tokens", "POST", { token: t, platform: "ANDROID" }, a.cookie)).status, 200);
    const kept = await ownTokens(a.id);
    assert.equal(kept.length, PUSH_DEVICE_CAP);
    assert.ok(kept.includes(many.at(-1)!) && !kept.includes(many[0]!), "oldest devices dropped, newest kept");
  } finally { off(); }
});

test("G15-4 send (mocked transport): minimal payload, allowlisted deep link, invalid tokens pruned; nothing sent to other accounts", async () => {
  on();
  try {
    const valid = (await ownTokens(a.id))[0]!;
    const dead = (await ownTokens(a.id))[1]!;
    const bToken = tok("b-only");
    await request("/push/tokens", "POST", { token: bToken, platform: "IOS" }, b.cookie);
    const listingId = randomUUID();
    const { calls, transport } = mockTransport([dead]);
    const outcome = await sendPushForNotification({ recipientId: a.id, templateKey: "OFFER_PUBLISHED", data: { listingId } }, { transport });
    assert.equal(outcome.status, "SENT");
    assert.equal((outcome as any).pruned, 1);
    assert.equal(calls.length, 1);
    assert.ok(calls[0]!.tokens.includes(valid) && !calls[0]!.tokens.includes(bToken));
    assert.deepEqual(Object.keys(calls[0]!.message).sort(), ["body", "category", "link", "title"]);
    assert.equal(calls[0]!.message.link, `/offers/${listingId}`);
    assert.equal(calls[0]!.message.category, "LISTINGS");
    assert.ok(!(await ownTokens(a.id)).includes(dead), "invalid token pruned");
    assert.ok((await ownTokens(b.id)).includes(bToken), "B untouched");
    // Deep links: only allowlisted app paths.
    for (const bad of ["https://evil.example/x", "//evil.example", "/offers/not-an-id", "/admin", "/account/../admin", "javascript:alert(1)"]) assert.equal(safeDeepLink(bad), "/ai");
    assert.equal(safeDeepLink("/account"), "/account");
  } finally { off(); }
});

test("G15-5 per-category preferences: opting out of LISTINGS stops that push; other categories still send", async () => {
  on();
  try {
    const put = await request("/push/preferences", "PUT", { LISTINGS: false }, a.cookie);
    assert.equal(put.status, 200, put.raw);
    assert.equal(put.data.categories.LISTINGS, false);
    assert.equal(put.data.categories.TRUST, true);
    assert.equal((await request("/push/preferences", "PUT", { UNKNOWN: true }, a.cookie)).status, 400);
    const { calls, transport } = mockTransport();
    assert.deepEqual(await sendPushForNotification({ recipientId: a.id, templateKey: "OFFER_PUBLISHED", data: { listingId: randomUUID() } }, { transport }), { status: "OPTED_OUT" });
    assert.equal(calls.length, 0);
    const trust = await sendPushForNotification({ recipientId: a.id, templateKey: "REPORT_RESOLVED", data: { reportId: randomUUID(), status: "RESOLVED" } }, { transport });
    assert.equal(trust.status, "SENT");
    assert.equal(calls[0]!.message.link, "/account");
    // B's preferences are separate.
    assert.equal((await request("/push/preferences", "GET", undefined, b.cookie)).data.categories.LISTINGS, true);
    // Without a transport (no firebase credentials) nothing is sent and nothing throws.
    delete process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    assert.deepEqual(await sendPushForNotification({ recipientId: a.id, templateKey: "REPORT_RESOLVED", data: { reportId: randomUUID(), status: "RESOLVED" } }), { status: "NOT_CONFIGURED" });
  } finally { off(); }
});

test("G15-6 register is rate limited per account (20 / 15 min)", async () => {
  on();
  try {
    const c = await register("كثير الأجهزة");
    let limited = 0;
    for (let i = 0; i < 22; i++) if ((await request("/push/tokens", "POST", { token: tok(`rl${i}`), platform: "WEB" }, c.cookie)).status === 429) limited++;
    assert.ok(limited >= 1, "429 after the budget");
  } finally { off(); }
});

test("G15-7 schema: 0089 tables exist with their constraints", async () => {
  const { rows } = await pool.query(`SELECT conname FROM pg_constraint WHERE conrelid IN ('push_tokens'::regclass,'push_preferences'::regclass) ORDER BY 1`);
  const names = rows.map((r: any) => r.conname);
  for (const c of ["push_preferences_category_valid", "push_preferences_pk", "push_tokens_platform_valid", "push_tokens_token_shape"]) assert.ok(names.includes(c), c);
  void pushPreferences;
});
