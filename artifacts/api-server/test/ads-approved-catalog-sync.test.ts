/**
 * PR-A2: the approved promotion prices into a production-like source market, by an admin command.
 * Preview first, insert-only, admin and confirm guarded, audited; other markets keep taking converted
 * prices through the existing JOD sync. Pay-per-click is deferred: its cells are written disabled.
 *
 * The "production-like" market is a fresh JOD market made for this run (a copy of JO's settings with
 * no promotion products), so the dev seed's JO rows do not hide what the command adds.
 * Disposable local PostgreSQL only; no model, no provider, no external rate service.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, like } from "drizzle-orm";
import { db, marketAudit, markets, pool, promotionProducts, users } from "@workspace/db";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { APPROVED_AD_CELLS, syncApprovedAdCatalog } from "../src/lib/ads/approved-catalog";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = Math.floor(Math.random() * 30_000);
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", "X-Forwarded-For": `198.18.${(ipn >> 8) & 255}.${ipn++ & 255}`, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await r.text();
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 51_760_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Ac-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `Catalog ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password,
    acceptTerms: true, verificationToken: v.data.verificationToken,
  });
  assert.equal(c.status, 201, c.raw);
  return c.data.user.id as string;
}

// ISO user-assigned codes (XA–XZ, without Kosovo's XK): never a real market.
const code = `X${"ABCDEFGHIJLMNOPQRSTUVWYZ"[Math.floor(Math.random() * 24)]}`;
const [jo] = await db.select().from(markets).where(eq(markets.id, "JO"));
assert.equal((await db.select().from(markets).where(eq(markets.id, code))).length, 0, `${code} is free`);
await db.insert(markets).values({ ...jo, id: code, countryCode: code, createdAt: new Date(), updatedAt: new Date() } as any);
const admin = await account("admin");
await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin));
const seller = await account("seller");
const rows = () => db.select().from(promotionProducts).where(eq(promotionProducts.marketId, code));
const audits = () => db.select().from(marketAudit).where(and(eq(marketAudit.marketId, code), eq(marketAudit.action, "COMMERCIAL_PRODUCTS_APPROVED_SYNC")));

after(async () => {
  await db.delete(marketAudit).where(eq(marketAudit.marketId, code)).catch(() => undefined);
  await db.delete(promotionProducts).where(eq(promotionProducts.marketId, code)).catch(() => undefined);
  await db.delete(markets).where(eq(markets.id, code)).catch(() => undefined);
  server.close();
  await pool.end();
});

test("CAT-01 guards: a non-admin is refused; production refuses without the confirm switch; a non-JOD market is refused", async () => {
  await assert.rejects(syncApprovedAdCatalog({ marketCode: code, apply: false, actorId: seller }), (e: any) => e.code === "ADMIN_REQUIRED");
  await assert.rejects(syncApprovedAdCatalog({ marketCode: code, apply: false, actorId: "no-such-user" }), (e: any) => e.code === "ADMIN_REQUIRED");
  await assert.rejects(
    syncApprovedAdCatalog({ marketCode: code, apply: true, actorId: admin }, { ...process.env, NODE_ENV: "production" }),
    (e: any) => e.code === "CONFIRM_REQUIRED",
  );
  await assert.rejects(syncApprovedAdCatalog({ marketCode: "KW", apply: false, actorId: admin }), (e: any) => e.code === "NOT_JOD");
  assert.equal((await rows()).length, 0, "nothing written by a refused run");
});

test("CAT-02 preview lists the 32 approved prices and writes nothing; apply adds them once, audited; a second run adds nothing", async () => {
  assert.equal(APPROVED_AD_CELLS.length, 32);
  const preview = await syncApprovedAdCatalog({ marketCode: code, apply: false, actorId: admin });
  assert.equal(preview.toAdd, 32);
  assert.equal(preview.applied, false);
  assert.equal((await rows()).length, 0);
  const storeBoost = preview.items.find((item) => item.key === "store_boost-7d")!;
  assert.ok(storeBoost.priceLabel.includes("JOD") || storeBoost.priceLabel.length > 0, JSON.stringify(storeBoost));

  // Production-like: NODE_ENV=production with the confirm switch.
  const applied = await syncApprovedAdCatalog({ marketCode: code, apply: true, actorId: admin }, { ...process.env, NODE_ENV: "production", DINAR_APPROVED_CATALOG_SYNC: "confirm" });
  assert.equal(applied.toAdd, 32);
  assert.equal(applied.applied, true);
  const written = await rows();
  assert.equal(written.length, 32);
  assert.ok(written.every((row) => row.id.startsWith("approved-") && row.createdBy === admin && row.currencyCode === "JOD"));
  const cpc = written.filter((row) => row.chargingMode === "PREPAID_BUDGET");
  assert.equal(cpc.length, 2);
  assert.ok(cpc.every((row) => row.enabled === false), "pay-per-click is deferred: recorded, not sold");
  assert.ok(written.filter((row) => row.chargingMode === "FIXED").every((row) => row.enabled));
  assert.equal((await audits()).length, 1);

  const again = await syncApprovedAdCatalog({ marketCode: code, apply: true, actorId: admin });
  assert.equal(again.toAdd, 0);
  assert.equal(again.present, 32);
  assert.equal(again.applied, false);
  assert.equal((await rows()).length, 32);
  assert.equal((await audits()).length, 1, "no audit entry for a run that adds nothing");
});

test("CAT-03 a price the operator changed, disabled or replaced is never touched", async () => {
  const [edited] = await db.select().from(promotionProducts).where(eq(promotionProducts.id, `approved-store_boost-7d-${code}`));
  await db.update(promotionProducts).set({ priceMinor: edited.priceMinor + 1_250, enabled: false }).where(eq(promotionProducts.id, edited.id));
  // The operator replaced another cell with their own row (own id, own price).
  const [hero] = await db.select().from(promotionProducts).where(like(promotionProducts.id, `approved-hero-7d-${code}`));
  await db.delete(promotionProducts).where(eq(promotionProducts.id, hero.id));
  await db.insert(promotionProducts).values({ ...hero, id: `ops-hero-${code}`, priceMinor: 99_000, createdAt: new Date(), updatedAt: new Date() });

  const run = await syncApprovedAdCatalog({ marketCode: code, apply: true, actorId: admin });
  assert.equal(run.toAdd, 0, JSON.stringify(run.items));
  const [after1] = await db.select().from(promotionProducts).where(eq(promotionProducts.id, edited.id));
  assert.equal(after1.priceMinor, edited.priceMinor + 1_250);
  assert.equal(after1.enabled, false);
  assert.equal((await db.select().from(promotionProducts).where(eq(promotionProducts.id, `ops-hero-${code}`)))[0].priceMinor, 99_000);
  assert.equal((await db.select().from(promotionProducts).where(eq(promotionProducts.id, hero.id))).length, 0, "not re-added beside the operator's row");
});
