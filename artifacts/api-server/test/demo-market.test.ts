/** Acceptance demo products: every ad shows, only on the staging Sandbox, and an admin removes them in one sentence. */
import "./listing-photo-shim"; // starts the loopback object storage
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { birdCampaigns, db, listingPromotions, markets, offers, pool, sessions, users } from "@workspace/db";
import app from "../src/app";
import { appendCommercialPolicy } from "../src/lib/commercial-policy-append";
import { registerPromotionBillingProvider, unregisterPromotionBillingProvider } from "../src/lib/promotion-billing";
import { ensureSandboxAdPrices } from "../src/lib/ads/sandbox-ad-prices";
import { addDemoMarket, DEMO_COUNT, DEMO_SELLER_ID, ensureDemoMarket } from "../src/lib/demo-market";
import { trialEntryUntil } from "../src/lib/trial-accounts";
import { trialAccountsIntent, demoMarketIntent } from "../src/ai/demo-market-turn";
import { displayPlacementCards } from "../src/lib/welcome-ads";
import { listManualBirdCampaigns } from "../src/lib/ads/jassim-bird";
import { searchMarketplaceListings } from "../src/lib/marketplace-listings";
import { placementTier, rankSponsored } from "../src/lib/promotions";
import { saveDemandRequest } from "../src/lib/demand-requests";
import { listingViewCounts } from "../src/lib/listing-views";
import { goSellPlanFor } from "../src/lib/ads/go-sell";
import { allMarkets } from "../src/lib/markets";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

import { resolveUploadedPhotos } from "./listing-photo-fixture";
// Contact-first release: this suite exercises the dormant cart/checkout module (owner decision 05/12).
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
process.env.VITE_BDINAR_COMMERCE_MODE = "CHECKOUT"; // the web build offers the dormant cart too

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
process.env.DINAR_JASSIM_ADS_PAYMENTS = "true";
const run = randomUUID().slice(0, 5);
const checkouts = new Map<string, string>();
registerPromotionBillingProvider({
  key: "test-gateway",
  displayName: "بوابة الاختبار",
  currencies: new Set(["JOD"]),
  async createCheckout(input) {
    const id = `tg_${checkouts.size + 1}_${run}`;
    checkouts.set(id, input.promotionId);
    return { checkoutId: id, checkoutUrl: `https://pay.test-gateway.example/${id}` };
  },
  async checkoutUrl(id) {
    return `https://pay.test-gateway.example/${id}`;
  },
});
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
after(async () => {
  unregisterPromotionBillingProvider("test-gateway");
  for (const key of ["DINAR_JASSIM_ADS", "DINAR_JASSIM_ADS_PAYMENTS"]) delete process.env[key];
  server.close();
  await pool.end();
});
let ipn = Math.floor(Math.random() * 30_000);
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json", "X-Forwarded-For": `198.62.${(ipn >> 8) & 255}.${ipn++ & 255}`, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await r.text();
  let data: any;
  try { data = JSON.parse(raw); } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 51_210_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Pl-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", { displayName: `PL ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id as string, cookie: c.cookie };
}
const admin = await account("admin");
await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin.id));
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
await appendCommercialPolicy({ marketId: "JO", policy: { advertisingBillingActivation: "PROVIDER_DIRECT", advertisingBillingProvider: "test-gateway" }, actorId: admin.id });
async function conversation(who: { cookie: string }) {
  const created = await request("/ai/conversations", "POST", {}, who.cookie);
  const conversationId = created.data.conversation?.id ?? created.data.id;
  return async (message: string) => {
    const r = await fetch(`${base}/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: who.cookie }, body: JSON.stringify({ message }) });
    const raw = await r.text();
    const complete = raw.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((e) => e.type === "complete");
    assert.ok(complete, `${message}: ${raw.slice(0, 300)}`);
    const blocks = complete.assistantMessage.blocks ?? [];
    return {
      body: complete.assistantMessage.body as string,
      listings: blocks.flatMap((block: any) => block?.payload?.listings ?? []),
      commerce: blocks[0]?.payload?.commerce ?? {},
      card: blocks.map((block: any) => block?.payload?.adsCampaign).find(Boolean) ?? null,
    };
  };
}

const viewer = await account("viewer");
const staging = { DINAR_SANDBOX_PAYMENTS: "true", DINAR_DEPLOYMENT_ENV: "staging", DINAR_WHOP_ENVIRONMENT: "sandbox" } as const;
const mine = eq(offers.sellerId, DEMO_SELLER_ID);
const published = async () => (await db.select().from(offers).where(and(mine, eq(offers.status, "PUBLISHED")))).length;

test("DEMO-01 nothing is added outside the staging Sandbox", async () => {
  await ensureDemoMarket({ ...staging, DINAR_DEPLOYMENT_ENV: "production" });
  await ensureDemoMarket({ ...staging, DINAR_WHOP_ENVIRONMENT: "production" });
  assert.equal(await addDemoMarket("JO", new Date(), {}), 0);
  assert.equal((await db.select().from(users).where(eq(users.id, DEMO_SELLER_ID))).length, 0);
});

test("DEMO-02 every ad is served, labelled as a demo; an admin removes and restores them; a start never re-adds them", async () => {
  Object.assign(process.env, staging);
  try {
    await ensureSandboxAdPrices("JO");
    await ensureDemoMarket();
    // Rows of the first version: the advertised ones newer than the plain ones. A start puts them behind.
    await db.update(offers).set({ createdAt: new Date() }).where(eq(offers.id, "demo-market-vip"));
    await ensureDemoMarket();
    assert.equal(await published(), DEMO_COUNT);
    const market = (await allMarkets()).find((row) => row.id === "JO")! as any;
    const shown = async (placement: "HERO" | "SIDEBAR" | "TOP_BAR") => (await displayPlacementCards({ placement, market })).cards;
    const hero = await shown("HERO");
    assert.ok(hero.some((card) => /دراجة/u.test(card.title)) && hero.some((card) => /سماعات/u.test(card.title)), JSON.stringify(hero));
    assert.ok((await shown("SIDEBAR")).some((card) => /دراجة|سماعات/u.test(card.title)));
    assert.match((await shown("TOP_BAR"))[0]?.title ?? "", /تجريبي — كاميرا/u);
    assert.equal((await listManualBirdCampaigns({ userId: viewer.id, market })).filter((row) => /عطر/u.test(row.productTitle)).length, 1);
    const found = await searchMarketplaceListings(market, { search: "سماعات", conversational: true, limit: 24, viewerId: viewer.id });
    const ads = found.filter((row) => row.isSponsored);
    assert.equal(found.length, 24);
    assert.deepEqual(ads.map((row) => `${row.id} ${row.sponsoredTier}`), ["demo-market-vip VIP", "demo-market-featured STANDARD"], "VIP is ahead of featured");
    assert.ok(found.every((row) => row.title.startsWith("تجريبي — ")));
    const photo = await fetch(`${base}/storage${(await db.select().from(offers).where(eq(offers.id, "demo-market-vip")))[0]!.data.imageUrl}`);
    assert.equal(photo.status, 200, "the picture loads for a visitor");
    assert.equal((await db.select().from(listingPromotions).where(and(eq(listingPromotions.sellerId, DEMO_SELLER_ID), eq(listingPromotions.placementSnapshot, "DEMAND"), eq(listingPromotions.status, "ACTIVE")))).length, 1);

    // «روح بِع لي»: the buyer who asked for an alert gets it inside Jassim, opens the product, and the view counts.
    const buyer = await conversation(viewer);
    assert.match((await buyer("تنبيهاتي")).body, /لا توجد لديك تنبيهات/u);
    assert.equal((await saveDemandRequest({ buyerId: viewer.id, market, needText: "حذاء رياضي", consent: true })).notified, 1);
    const unread = async () => (await request("/demand-requests/matches", "GET", undefined, viewer.cookie)).data.matches.filter((row: any) => row.status === "UNREAD").map((row: any) => row.listingId);
    assert.deepEqual(await unread(), ["demo-market-shoes"]);
    const alert = await buyer("تنبيهاتي");
    assert.match(alert.body, /ممول/u);
    assert.deepEqual(alert.listings.map((row: any) => [row.id, row.isSponsored]), [["demo-market-shoes", true]]);
    assert.deepEqual(await unread(), [], "opened alerts are seen");
    const before = (await listingViewCounts(["demo-market-shoes"])).get("demo-market-shoes") ?? 0;
    assert.equal((await buyer("افتح العرض الأول")).listings[0]?.id, "demo-market-shoes");
    assert.equal((await listingViewCounts(["demo-market-shoes"])).get("demo-market-shoes"), before + 1, "opened in the conversation counts as a view");
    assert.ok((await goSellPlanFor({ sellerId: DEMO_SELLER_ID, market })).items.length > 0);
    assert.match((await buyer("احذف تنبيهاتي")).body, /حذفت طلبات التنبيه/u);
    assert.match((await buyer("تنبيهاتي")).body, /لا توجد لديك تنبيهات/u);

    assert.equal(demoMarketIntent("احذف المنتجات التجريبية"), "REMOVE");
    assert.equal(demoMarketIntent("أضف المنتجات التجريبية"), "ADD");
    for (const other of ["احذف منتجاتي", "المنتجات التجريبية", "أضف منتج تجريبي للبيع"]) assert.equal(demoMarketIntent(other), undefined, other);
    await (await conversation(viewer))("احذف المنتجات التجريبية");
    assert.equal(await published(), DEMO_COUNT, "only an admin removes them");
    const say = await conversation(admin);
    assert.match((await say("احذف المنتجات التجريبية")).body, /حذفت المنتجات التجريبية/u);
    assert.equal(await published(), 0);
    assert.equal((await db.select().from(listingPromotions).where(and(eq(listingPromotions.sellerId, DEMO_SELLER_ID), inArray(listingPromotions.status, ["ACTIVE", "PAUSED"])))).length, 0);
    assert.equal((await db.select().from(birdCampaigns).where(and(eq(birdCampaigns.sellerId, DEMO_SELLER_ID), eq(birdCampaigns.status, "ACTIVE")))).length, 0);
    await ensureDemoMarket();
    assert.equal(await published(), 0, "a restart does not bring them back");
    assert.match((await say("أضف المنتجات التجريبية")).body, /أضفت المنتجات التجريبية \(45\)/u);
    assert.equal(await published(), DEMO_COUNT);
  } finally {
    for (const key of Object.keys(staging)) delete process.env[key];
  }
});

test("DEMO-03 VIP stands ahead of any other ad by what was sold, never by weight; the dedicated surface ads keep their place", () => {
  const ranked = rankSponsored([
    { id: "featured", tier: placementTier("FEATURED"), score: 9 },
    { id: "vip", tier: placementTier("VIP"), score: 0.1 },
    { id: "boost", tier: placementTier("PRODUCT_BOOST"), score: 5 },
  ], 2);
  assert.deepEqual(ranked.map((row) => row.id), ["vip", "featured"]);
  assert.equal(placementTier("SIDEBAR"), placementTier("VIP"));
  // On its own surface the ad that bought it comes before a visiting VIP, whatever the score.
  const hero = rankSponsored([
    { id: "vip", tier: placementTier("VIP", "HERO"), score: 9 },
    { id: "hero", tier: placementTier("HERO", "HERO"), score: 0.1 },
  ], 2);
  assert.deepEqual(hero.map((row) => row.id), ["hero", "vip"]);
});

test("DEMO-03 equal ads take turns, evenly; a better match or a higher tier never moves", () => {
  const at = (n: number) => new Date(Date.UTC(2027, 0, 1) + n * 10 * 60_000);
  const ads = [{ id: "a", tier: 0, score: 1 }, { id: "b", tier: 0, score: 1 }, { id: "c", tier: 0, score: 1 }, { id: "weak", tier: 0, score: 0.9 }];
  delete process.env.DINAR_AD_FAIR_ROTATION;
  assert.deepEqual([at(0), at(1), at(2)].map((now) => rankSponsored(ads, 1, now)[0]!.id), ["a", "a", "a"], "off: as before");
  process.env.DINAR_AD_FAIR_ROTATION = "true";
  try {
    const first: Record<string, number> = {};
    for (let n = 0; n < 3_000; n++) {
      const [top] = rankSponsored(ads, 1, at(n));
      first[top!.id] = (first[top!.id] ?? 0) + 1;
      assert.equal(rankSponsored([...ads, { id: "vip", tier: 1, score: 0.1 }], 1, at(n))[0]!.id, "vip");
    }
    assert.equal(first.weak, undefined);
    for (const id of ["a", "b", "c"]) assert.ok(first[id]! > 900 && first[id]! < 1_100, `${id} ${first[id]}`);
    assert.deepEqual(rankSponsored(ads, 4, at(5)), rankSponsored([...ads].reverse(), 4, new Date(at(5).getTime() + 599_000)), "the same order inside one turn");
  } finally { delete process.env.DINAR_AD_FAIR_ROTATION; }
});

test("DEMO-03 trial accounts: an admin's one-time links on the staging Sandbox only, and an order between them", async () => {
  const links = async () => {
    const reply = await (await conversation(admin))("أعطني حسابات التجربة");
    return [...reply.body.matchAll(/https:\/\/trial\.example(\/api\/auth\/trial\/[\w-]+)/gu)].map((match) => match[1]!.slice(4));
  };
  const open = async (path: string, cookie = "") => {
    const r = await fetch(base + path, { redirect: "manual", headers: cookie ? { cookie } : {} });
    return { status: r.status, cookie: r.headers.get("set-cookie")?.match(/bdinar_session=[^;]+/u)?.[0] ?? "" };
  };
  assert.deepEqual(["أعطني حسابات التجربة", "حسابات تجريبية", "احذف الحسابات التجريبية", "كم حساب عندي", "احذف حسابي"].map(trialAccountsIntent), ["LINKS", "LINKS", "REMOVE", undefined, undefined]);
  for (const said of ["جاسم اعطني حسابات تجريبية", "بدي حساب تجربة", "وين حسابات التجربة؟", "روابط حسابات التجربة", "ارسل لي روابط دخول حسابات التجربة", "حسابات للتجربة"])
    assert.equal(trialAccountsIntent(said), "LINKS", said);
  for (const said of ["حساب المدير", "احذف حسابي", "انشئ حساب جديد", "بيع حسابات تجربة نتفلكس"]) assert.equal(trialAccountsIntent(said), undefined, said);
  process.env.DINAR_DIRECT_ORDERS = "true";
  delete process.env.BDINAR_COMMERCE_MODE;
  process.env.APP_ORIGIN = "https://trial.example";
  assert.equal((await links()).length, 0, "nothing without the staging Sandbox");
  Object.assign(process.env, staging);
  try {
    const refused = (await (await conversation(viewer))("أعطني حسابات التجربة")).body;
    assert.doesNotMatch(refused, /auth\/trial/u, "an admin only");
    assert.match(refused, /ليس حساب مدير/u, "and told why");
    process.env.OWNER_IDS = viewer.id;
    assert.match((await (await conversation(viewer))("ابي روابط حسابات التجربة")).body, /auth\/trial/u, "the owner's account by OWNER_IDS");
    delete process.env.OWNER_IDS;
    const [buyerLink, sellerLink, driverLink, ...rest] = await links();
    assert.ok(buyerLink && sellerLink && driverLink && !rest.length);
    assert.equal((await open(buyerLink, viewer.cookie)).status, 409, "nobody is signed out of their own account");
    const [buyer, seller, driver] = [await open(buyerLink), await open(sellerLink), await open(driverLink)];
    assert.deepEqual([buyer, seller, driver].map((row) => row.status), [303, 303, 303]);
    await request("/auth/logout", "POST", {}, buyer.cookie);
    assert.equal((await request("/auth/me", "GET", undefined, buyer.cookie)).data.user, null);
    Object.assign(buyer, await open(buyerLink));
    assert.equal(buyer.status, 303, "the same link signs in again after signing out, until it ends");
    const token = buyerLink.split("/").pop()!;
    assert.equal((await request("/auth/me", "GET", undefined, `bdinar_session=${(await links())[0]!.split("/").pop()}`)).data.user, null, "a link is not a session");
    assert.ok(token.length > 40);
    const me = (await request("/auth/me", "GET", undefined, buyer.cookie)).data;
    assert.deepEqual([me.user.id, me.user.role === "ADMIN"], ["trial-buyer", false]);

    process.env.APP_ORIGIN = "";
    const placed = await request("/direct-orders", "POST", { listingId: "trial-listing-delivery", ref: randomUUID(), quantity: 1, method: "CASH_IN_PERSON", phone: "+962790000555", expectedSubtotalMinor: 12_000, address: { city: "عمان", area: "خلدا", details: "شارع التجربة 1" } }, buyer.cookie);
    assert.equal(placed.status, 201, placed.raw);
    const order = `/direct-orders/${placed.data.orderId}`;
    assert.equal((await request(`${order}/accept`, "POST", {}, seller.cookie)).data.status, "ACCEPTED");
    const { options } = (await request(`${order}/carriers`, "GET", undefined, seller.cookie)).data;
    assert.deepEqual(options.map((row: any) => row.id), ["d:trial-driver-profile"]);
    assert.equal((await request(`${order}/carrier`, "POST", { option: options[0].id }, seller.cookie)).status, 201);
    assert.equal((await request("/delivery-jobs", "GET", undefined, driver.cookie)).data.jobs.length, 1);

    process.env.APP_ORIGIN = "https://trial.example";
    const unused = (await links())[0]!;
    await (await conversation(admin))("احذف حسابات التجربة");
    assert.equal((await open(unused)).status, 410);
    assert.equal((await request("/auth/me", "GET", undefined, buyer.cookie)).data.user, null);
    process.env.DINAR_DEPLOYMENT_ENV = "production";
    assert.equal((await open(unused)).status, 404);
  } finally {
    for (const key of [...Object.keys(staging), "APP_ORIGIN", "DINAR_DIRECT_ORDERS"]) delete process.env[key];
  }
});

test("DEMO-04 a live test's entry: closed by default, a day at most, never in production, no signed-in account, and it ends by itself", async () => {
  const now = new Date("2026-12-27T10:00:00Z");
  const env = { ...staging, DINAR_TRIAL_ENTRY_UNTIL: "2026-12-28T09:00:00Z", APP_ORIGIN: "https://trial.example" } as NodeJS.ProcessEnv;
  assert.equal(trialEntryUntil(now, env)?.toISOString(), "2026-12-28T09:00:00.000Z");
  for (const [why, change] of [
    ["no value", { DINAR_TRIAL_ENTRY_UNTIL: undefined }], ["on is not a time", { DINAR_TRIAL_ENTRY_UNTIL: "true" }],
    ["passed", { DINAR_TRIAL_ENTRY_UNTIL: "2026-12-27T09:59:00Z" }], ["over a day", { DINAR_TRIAL_ENTRY_UNTIL: "2026-12-28T10:01:00Z" }],
    ["not staging", { DINAR_DEPLOYMENT_ENV: "production" }], ["real payments", { DINAR_WHOP_ENVIRONMENT: "production" }],
    ["the host says production", { RAILWAY_ENVIRONMENT_NAME: "production" }], ["the real site", { APP_ORIGIN: "https://jassimai.com" }], ["its subdomain", { APP_ORIGIN: "https://www.jassimai.com/" }],
  ] as const) assert.equal(trialEntryUntil(now, { ...env, ...change } as NodeJS.ProcessEnv), undefined, why);

  // A visitor talks to Jassim through the preview route, as the page does.
  const guest = async (message: string) => (await request("/ai/preview", "POST", { message, marketId: "JO" })).raw as string;
  const linksIn = (raw: string) => [...new Set([...raw.matchAll(/https:\/\/trial\.example\/api(\/auth\/trial\/[\w-]+)/gu)].map((match) => match[1]!))];
  Object.assign(process.env, staging, { APP_ORIGIN: "https://trial.example" });
  try {
    assert.equal(linksIn(await guest("أعطني حسابات التجربة")).length, 0, "closed by default");
    const until = new Date(Math.floor(Date.now() / 1000) * 1000 + 60 * 60_000 * 3);
    process.env.DINAR_TRIAL_ENTRY_UNTIL = until.toISOString().replace(".000Z", "Z");
    const links = linksIn(await guest("أعطني حسابات التجربة"));
    assert.equal(links.length, 3, "a visitor gets the three");
    assert.doesNotMatch((await (await conversation(viewer))("أعطني حسابات التجربة")).body, /auth\/trial/u, "someone's own account still does not");
    const opened = await fetch(base + links[0], { redirect: "manual" });
    assert.equal(opened.status, 303);
    const buyer = opened.headers.get("set-cookie")!.match(/bdinar_session=[^;]+/u)![0];
    const me = (await request("/auth/me", "GET", undefined, buyer)).data.user;
    assert.deepEqual([me.id, me.role === "ADMIN"], ["trial-buyer", false]);
    const held = await db.select().from(sessions).where(eq(sessions.userId, "trial-buyer"));
    assert.ok(held.length && held.every((row) => row.expiresAt <= until), "every session ends with the window");
    const again = (await (await conversation({ cookie: buyer } as never))("أعطني حسابات التجربة")).body;
    assert.doesNotMatch(again, /auth\/trial/u, "a signed-in account gets none, a trial one included");
    const twice = await fetch(base + links[0], { redirect: "manual", headers: { cookie: buyer } });
    assert.deepEqual([twice.status, twice.headers.get("location")], [303, "/"], "the same press again: they are already in");
    const before = await db.select({ id: offers.id }).from(offers).where(and(eq(offers.sellerId, "trial-seller"), eq(offers.status, "PUBLISHED")));
    await guest("احذف حسابات التجربة");
    assert.equal((await db.select({ id: offers.id }).from(offers).where(and(eq(offers.sellerId, "trial-seller"), eq(offers.status, "PUBLISHED")))).length, before.length, "a visitor removes nothing");
  } finally {
    for (const key of [...Object.keys(staging), "APP_ORIGIN", "DINAR_TRIAL_ENTRY_UNTIL"]) delete process.env[key];
  }
});
