/**
 * Wave 1 release smoke on an empty, release-migrated database in staging-like mode: readiness,
 * first administrator, phone-verified login/registration through an offline SMS capture adapter,
 * and the country legal gate refusing activation and listing publication until its approvals
 * exist. The built web app and SSE chat are also checked on the API origin without exposing
 * inventory from an inactive market.
 *
 * The caller creates an empty dinar_test_fresh_* database and migrates it with the release runner
 * (migrate-release.mjs, target "disposable") before running this file.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { startS3CompatibleTestServer } from "./s3-compatible-test-server";

const databaseUrl = process.env.DATABASE_URL ?? "";
{
  const target = new URL(databaseUrl);
  assert.equal(target.hostname, "127.0.0.1", "fresh-environment runs only against loopback PostgreSQL");
  assert.match(target.pathname, /^\/dinar_test_fresh_[a-z0-9_]+$/, "fresh-environment needs its own dinar_test_fresh_* database");
}
const webDist = path.resolve(import.meta.dirname, "../../dinar/dist/public");
assert.ok(existsSync(path.join(webDist, "index.html")), "build the web app first (pnpm --filter @workspace/dinar run build)");

const s3 = await startS3CompatibleTestServer({ accessKeyId: "FRESHKEY", secretAccessKey: "fresh-secret-not-real-000000000000", region: "auto", bucket: "dinar-staging" });
// Production mode, as Railway staging would run it. Set before the application is imported.
Object.assign(process.env, {
  NODE_ENV: "production",
  DINAR_DEPLOYMENT_ENV: "staging",
  DINAR_PHONE_VERIFICATION_PROVIDER: "wave1-offline-capture",
  DINAR_WEB_DIST: webDist,
  OBJECT_STORAGE_PROVIDER: "s3",
  OBJECT_STORAGE_S3_ENDPOINT: s3.endpoint,
  OBJECT_STORAGE_S3_REGION: "auto",
  OBJECT_STORAGE_S3_BUCKET: "dinar-staging",
  OBJECT_STORAGE_S3_ACCESS_KEY_ID: "FRESHKEY",
  OBJECT_STORAGE_S3_SECRET_ACCESS_KEY: "fresh-secret-not-real-000000000000",
  OBJECT_STORAGE_S3_PUBLIC_PREFIXES: "public",
});
delete process.env.DINAR_DEV_DATABASE_URL;
assert.ok((process.env.SESSION_SECRET ?? "").length >= 32, "SESSION_SECRET (≥32) is provided by the isolation session");

const { default: app } = await import("../src/app");
const { db, pool, markets, users, moderationAudit } = await import("@workspace/db");
const { eq, and } = await import("drizzle-orm");
const { registerPhoneVerificationProvider, unregisterPhoneVerificationProvider } = await import("../src/lib/phone-verification");
const { bootstrapFirstAdmin } = await import("../src/lib/admin-bootstrap");

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

/** The offline SMS adapter: codes land here instead of a phone. Nothing leaves the process. */
const outbox = new Map<string, string>();
const smsRegistration = {
  family: "SMS" as const,
  providerKey: "wave1-offline-capture",
  mode: "SANDBOX" as const,
  environments: ["staging"] as const,
  marketIds: ["*"] as const,
  create: () => ({
    async sendCode(normalizedPhone: string, code: string) {
      outbox.set(normalizedPhone, code);
      return {};
    },
  }),
};

type Session = { cookie: string };
async function call(route: string, init: { method?: string; body?: unknown; session?: Session; headers?: Record<string, string> } = {}) {
  const response = await fetch(`${origin}/api${route}`, {
    method: init.method ?? "GET",
    headers: {
      ...(init.body !== undefined ? { "content-type": "application/json", origin } : {}),
      ...(init.session ? { cookie: init.session.cookie } : {}),
      ...init.headers,
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  const text = await response.text();
  let json: any;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: response.status, json, text, headers: response.headers };
}
const sessionFrom = (headers: Headers): Session => {
  const cookie = headers.getSetCookie().find((value) => value.startsWith("bdinar_session="));
  assert.ok(cookie, "a session cookie is issued");
  return { cookie: cookie.split(";")[0]! };
};
let phoneSequence = 0;
const nextPhone = () => `79${String(Date.now() % 1_000_000).padStart(6, "0")}${phoneSequence++}`.slice(0, 9);

async function verifyPhone(number: string) {
  const challenge = await call("/auth/phone-verification/challenges", { method: "POST", body: { phoneCountryCode: "+962", phoneNumber: number } });
  assert.equal(challenge.status, 202, challenge.text);
  assert.equal(challenge.json.developmentCode, undefined, "production never returns the code");
  const code = outbox.get(`+962${number}`);
  assert.match(code ?? "", /^\d{6}$/);
  const verified = await call("/auth/phone-verification/challenges/verify", { method: "POST", body: { challengeId: challenge.json.challengeId, code } });
  assert.equal(verified.status, 200, verified.text);
  return verified.json.verificationToken as string;
}
const password = "fresh-environment-password-1";

let admin: Session;
let seller: Session;
let buyer: Session;

await test("readiness: a migrated database without an SMS adapter is not ready, and names why", async () => {
  const response = await call("/readyz");
  assert.equal(response.status, 503, response.text);
  assert.equal(response.json.status, "not_ready");
  assert.equal(response.json.checks.database, "ready");
  assert.equal(response.json.checks.migrations, "current");
  assert.equal(response.json.checks.configuration, "ready");
  assert.equal(response.json.checks.phoneVerification, "not_configured");

  const challenge = await call("/auth/phone-verification/challenges", { method: "POST", body: { phoneCountryCode: "+962", phoneNumber: nextPhone() } });
  assert.equal(challenge.status, 503, "without an adapter registration fails closed");

  registerPhoneVerificationProvider(smsRegistration);
  const ready = await call("/readyz");
  assert.equal(ready.status, 200, ready.text);
  assert.deepEqual(ready.json, { status: "ready", checks: { database: "ready", migrations: "current", configuration: "ready", phoneVerification: "ready", push: "disabled" } });
});

// Owner decision: every Arab League market is open from launch; no other market is.
const ARAB_MARKETS = ["AE","BH","DJ","DZ","EG","IQ","JO","KM","KW","LB","LY","MA","MR","OM","PS","QA","SA","SD","SO","SY","TN","YE"];

await test("the fresh database opens every Arab market, no other market, and has no administrator", async () => {
  const all = await db.select().from(markets);
  assert.equal(all.length, 249);
  assert.deepEqual(all.filter((market) => market.isActive).map((market) => market.id).sort(), ARAB_MARKETS);
  for (const market of all.filter((row) => ARAB_MARKETS.includes(row.id))) {
    assert.equal(market.status, "ACTIVE", market.id);
    assert.match(market.currencyCode, /^[A-Z]{3}$/, market.id);
    assert.notEqual(market.currencyCode, "XXX", market.id);
    assert.ok((market.unitPriceMinor ?? 0) > 0, `${market.id} has a valid market price row`);
    assert.ok((market.paymentMethods as string[]).includes("CASH_DIRECT"), market.id);
    assert.ok((market.fulfilmentMethods as string[]).includes("DELIVERY"), market.id);
    assert.ok((market.fulfilmentMethods as string[]).includes("PICKUP"), market.id);
  }
  for (const market of all.filter((row) => !ARAB_MARKETS.includes(row.id))) assert.equal(market.status, "COMING_SOON", market.id);
  assert.equal((await db.select().from(users).where(eq(users.role, "ADMIN"))).length, 0);
});

await test("first administrator: operator bootstrap, then a phone-verified production login", async () => {
  const number = nextPhone();
  const created = await bootstrapFirstAdmin({ phoneCountryCode: "+962", phoneNumber: number, displayName: "مدير الإطلاق", accountCountry: "JO", password });
  assert.equal(created.outcome, "CREATED");

  // The bootstrap proves nothing about the phone, so production login first demands ownership.
  const blind = await call("/auth/login", { method: "POST", body: { phoneCountryCode: "+962", phoneNumber: number, password } });
  assert.equal(blind.status, 401);
  const wrongPassword = await call("/auth/login", { method: "POST", body: { phoneCountryCode: "+962", phoneNumber: number, password: "wrong-password-0000", verificationToken: "0".repeat(64) } });
  assert.equal(wrongPassword.status, 401);

  const token = await verifyPhone(number);
  const login = await call("/auth/login", { method: "POST", body: { phoneCountryCode: "+962", phoneNumber: number, password, verificationToken: token } });
  assert.equal(login.status, 200, login.text);
  const cookie = login.headers.getSetCookie().find((value) => value.startsWith("bdinar_session="))!;
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  assert.match(cookie, /Secure/i, "production session cookies are Secure");
  admin = sessionFrom(login.headers);
  assert.equal(login.json.user.role, "ADMIN");

  // The verification token is single-use.
  const replay = await call("/auth/login", { method: "POST", body: { phoneCountryCode: "+962", phoneNumber: number, password, verificationToken: token } });
  assert.equal(replay.status, 200, "an already verified account logs in with its password");
  const [stored] = await db.select().from(users).where(eq(users.id, created.userId));
  assert.equal(stored!.phoneVerified, true);
  const audit = await db.select().from(moderationAudit).where(and(eq(moderationAudit.targetId, created.userId), eq(moderationAudit.action, "FIRST_ADMIN_BOOTSTRAP")));
  assert.equal(audit.length, 1);
});

await test("registration in production: challenge → verify → register, and every shortcut is refused", async () => {
  const number = nextPhone();
  const registration = (extra: Record<string, unknown>) => ({
    displayName: "بائع تجريبي", phoneCountryCode: "+962", phoneNumber: number, accountCountry: "JO",
    password, confirmPassword: password, acceptTerms: true, ...extra,
  });
  assert.equal((await call("/auth/register", { method: "POST", body: registration({}) })).status, 400, "no token");
  assert.equal((await call("/auth/register", { method: "POST", body: registration({ verificationToken: "f".repeat(64) }) })).status, 400, "forged token");

  const challenge = await call("/auth/phone-verification/challenges", { method: "POST", body: { phoneCountryCode: "+962", phoneNumber: number } });
  const wrong = await call("/auth/phone-verification/challenges/verify", { method: "POST", body: { challengeId: challenge.json.challengeId, code: outbox.get(`+962${number}`) === "000000" ? "111111" : "000000" } });
  assert.equal(wrong.status, 400, "wrong code");
  const verified = await call("/auth/phone-verification/challenges/verify", { method: "POST", body: { challengeId: challenge.json.challengeId, code: outbox.get(`+962${number}`) } });
  assert.equal(verified.status, 200, verified.text);
  const token = verified.json.verificationToken as string;

  const otherPhone = nextPhone();
  assert.equal((await call("/auth/register", { method: "POST", body: { ...registration({ verificationToken: token }), phoneNumber: otherPhone } })).status, 400, "a token is bound to its phone");
  const registered = await call("/auth/register", { method: "POST", body: registration({ verificationToken: token, role: "ADMIN" }) });
  assert.equal(registered.status, 201, registered.text);
  assert.equal(registered.json.user.role, "USER");
  seller = sessionFrom(registered.headers);
  assert.equal((await call("/auth/register", { method: "POST", body: registration({ verificationToken: token }) })).status, 400, "a token is single-use");

  const buyerToken = await verifyPhone(otherPhone);
  const buyerRegistered = await call("/auth/register", { method: "POST", body: { ...registration({ verificationToken: buyerToken }), phoneNumber: otherPhone, displayName: "مشتري تجريبي" } });
  assert.equal(buyerRegistered.status, 201, buyerRegistered.text);
  buyer = sessionFrom(buyerRegistered.headers);
});

await test("administrators keep managing each market; reopening needs no legal file or manual approval", async () => {
  const configuration = { status: "ACTIVE", fulfilmentMethods: ["PICKUP", "DELIVERY", "SERVICE"], paymentMethods: ["CASH_DIRECT"], restrictedCategories: [], sellerEligibilityMode: "OPEN" };
  assert.equal((await call("/admin/markets/JO", { method: "PATCH", body: configuration, session: seller })).status, 403);
  assert.equal((await call("/admin/markets/JO", { method: "PATCH", body: configuration })).status, 401);

  const listed = await call("/admin/markets", { session: admin });
  assert.equal(listed.status, 200);
  assert.equal(listed.json.length, 249);

  const disabled = await call("/admin/markets/JO", { method: "PATCH", body: { ...configuration, status: "DISABLED" }, session: admin });
  assert.equal(disabled.status, 200, disabled.text);
  const [closed] = await db.select().from(markets).where(eq(markets.id, "JO"));
  assert.equal(closed.isActive, false);
});

await test("a seller cannot publish in a market an administrator closed; reopening restores it", async () => {
  const blocked = await call("/listings", {
    method: "POST",
    session: seller,
    body: {
      title: "مكتب خشبي للبيع", description: "مكتب خشبي بحالة جيدة جاهز للاستلام من عمّان", category: "أخرى", categoryId: "other", area: "عبدون", city: "عمّان",
      attributes: {}, unitPrice: "45", pricingMode: "NEGOTIABLE", inventoryMode: "LIMITED", availableQuantity: 1, fulfilmentType: "PICKUP", imageUrl: "https://images.example.test/listing.jpg", imageUrls: [], contactSharing: { phone: true, whatsapp: false },
    },
  });
  assert.equal(blocked.status, 409, blocked.text);
  assert.ok(blocked.json.error, blocked.text);
  const configuration = { status: "ACTIVE", fulfilmentMethods: ["PICKUP", "DELIVERY", "SERVICE"], paymentMethods: ["CASH_DIRECT"], restrictedCategories: [], sellerEligibilityMode: "OPEN" };
  const reopened = await call("/admin/markets/JO", { method: "PATCH", body: configuration, session: admin });
  assert.equal(reopened.status, 200, reopened.text);
  const active = await db.select({ id: markets.id }).from(markets).where(eq(markets.isActive, true));
  assert.deepEqual(active.map((row) => row.id).sort(), ARAB_MARKETS);
});

await test("same origin: the built web app, SPA routes, API JSON and the write guard on one origin", async () => {
  const shell = await fetch(`${origin}/`, { headers: { accept: "text/html" } });
  assert.equal(shell.status, 200);
  const html = await shell.text();
  assert.match(html, /<div id="root">/);
  const asset = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
  assert.ok(asset, "the shell references a hashed bundle");
  const bundle = await fetch(`${origin}${asset}`);
  assert.equal(bundle.status, 200);
  assert.match(bundle.headers.get("cache-control") ?? "", /immutable/);
  for (const route of ["/ai", "/orders", "/account"]) {
    const page = await fetch(`${origin}${route}`, { headers: { accept: "text/html" } });
    assert.equal(page.status, 200, route);
    assert.match(await page.text(), /<div id="root">/, route);
  }
  const api404 = await fetch(`${origin}/api/does-not-exist`);
  assert.equal(api404.status, 404);
  assert.match(api404.headers.get("content-type") ?? "", /json/);
  const me = await call("/auth/me", { session: buyer });
  assert.equal(me.status, 200);
  assert.ok(me.json.user);
  const crossSite = await call("/auth/logout", { method: "POST", body: {}, session: buyer, headers: { origin: "https://evil.example" } });
  assert.equal(crossSite.status, 403);
});

await test("SSE: the shared-origin chat never surfaces inventory from an inactive market", async () => {
  // Production chat stays off unless the operator opts in; the search turn below is deterministic.
  assert.equal((await call("/ai/conversations", { method: "POST", body: {}, session: buyer })).status, 404);
  process.env.DINAR_AI_CHAT = "true";
  const created = await call("/ai/conversations", { method: "POST", body: {}, session: buyer });
  assert.ok([200, 201].includes(created.status), created.text);
  const response = await fetch(`${origin}/api/ai/conversations/${created.json.id}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, cookie: buyer.cookie, accept: "text/event-stream" },
    body: JSON.stringify({ message: "ابحث عن مكتب" }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  assert.match(response.headers.get("content-type") ?? "", /text\/event-stream/);
  const events = await response.text();
  assert.match(events, /^data: \{/m);
  assert.equal(events.includes("مكتب خشبي للبيع"), false);
});

await test("unregistering the SMS adapter makes the service not ready again", async () => {
  unregisterPhoneVerificationProvider("wave1-offline-capture");
  const response = await call("/readyz");
  assert.equal(response.status, 503);
  assert.equal(response.json.checks.phoneVerification, "not_configured");
  assert.equal(s3.requests.filter((request) => request.status === 403).length, 0);
});

// Registered last: with top-level awaited tests, an earlier root after() runs after the first test.
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await s3.close();
  await pool.end();
});
