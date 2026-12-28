/**
 * What a visitor's browser trial found (2026-12-26): buying a numbered result, searches for a product that is
 * not on sale, «رخيصة», linking a store, a closed market in an old cookie, and ads that repeat or ignore the results.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { lookingFor } from "../src/ai/spoken-commands";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, markets, pool, users, offers } from "@workspace/db";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { addDemoMarket } from "../src/lib/demo-market";
import { titleRole } from "../src/lib/arabic-search-terms";
import { connectJoinIntent, connectStoreSection } from "../src/ai/connect-merchant-turn";
import { placeLine } from "../src/ai/places";
import { withoutEndedTrialLinks } from "../src/lib/trial-accounts";
import { effortFor } from "../src/ai/model-tier";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
Object.assign(process.env, {
  DINAR_SANDBOX_PAYMENTS: "true", DINAR_DEPLOYMENT_ENV: "staging", DINAR_WHOP_ENVIRONMENT: "sandbox",
  DINAR_CONNECT_ENABLED: "true", DINAR_DIRECT_ORDERS: "true", DINAR_JASSIM_ADS: "true", BDINAR_PROMOTIONS_ENABLED: "true",
});
delete process.env.BDINAR_COMMERCE_MODE;
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  const response = await fetch(base + path, { method, headers: { "content-type": "application/json", "X-Forwarded-For": `198.62.9.${ip++ % 250}`, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { /* an event stream */ }
  return { status: response.status, data, raw, cookie: response.headers.getSetCookie().map((row) => row.split(";")[0]).join("; ") };
}
const JO = "bdinar_guest_market=JO";
const guest = async (message: string, context: object = {}) => {
  const { status, data, raw } = await request("/ai/preview", "POST", { message, marketId: "JO", ...context }, JO);
  assert.equal(status, 200, raw);
  const results = data.blocks.find((block: any) => block.type === "LISTING_RESULTS")?.payload;
  return { ...data, titles: (results?.listings ?? []).map((row: any) => row.title.replace("تجريبي — ", "")), listings: results?.listings ?? [], context: results ? { query: data.query, resourceIds: results.resourceIds, searchState: data.searchState } : {}, card: data.blocks.find((block: any) => block.type === "SURFACE")?.payload };
};
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
await addDemoMarket();
let buyers = 0;
async function newBuyer() {
  const phoneNumber = String(56_600_000 + ((Date.now() + 7_919 * buyers++) % 90_000));
  const challenge = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: challenge.data.challengeId, code: challenge.data.developmentCode });
  const password = `Bf-${randomUUID().slice(0, 12)}!`;
  const buyer = await request("/auth/register", "POST", { displayName: "مشتري", accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken, city: "عمان", area: "الجبيهة" });
  assert.equal(buyer.status, 201, buyer.raw);
  await db.update(users).set({ activeMarketId: "JO" }).where(eq(users.id, buyer.data.user.id));
  return buyer;
}
test.after(async () => { server.close(); await pool.end(); });

test("BF-01 buying or offering on result 3 keeps result 3 through sign-in, however often it is pressed", async () => {
  const found = await guest("ابحث عن سماعات");
  const third = found.context.resourceIds[2];
  for (const said of ["اشتري العرض 3", "اشتري العرض 3", "اطلب الإعلان رقم 3", "قدّم عرض سعر على الإعلان رقم 3", "اطلب تسعيرة للإعلان رقم 3"]) {
    const reply = await guest(said, found.context);
    assert.deepEqual([reply.requiresAuth, reply.card?.surface, reply.card?.resourceIds], [true, "AUTH", [third]], said);
  }
  assert.match((await guest("اشتري العرض 90", found.context)).body, /اكتب رقمه/u);

  // Signing in continues the same words on the same listing.
  const buyer = await newBuyer();
  const messageId = randomUUID();
  const handoff = await request("/ai/conversations/guest-handoff", "POST", { handoffId: randomUUID(), userId: buyer.data.user.id, marketId: "JO", messages: [{ id: randomUUID(), actor: "USER", body: "ابحث عن سماعات" }], continuation: { messageId, body: "اشتري العرض 3", listingId: third } }, buyer.cookie);
  assert.ok(handoff.status < 300, handoff.raw);
  const turn = await request(`/ai/conversations/${handoff.data.conversation?.id ?? handoff.data.conversationId ?? handoff.data.id}/turns`, "POST", { message: "اشتري العرض 3" }, buyer.cookie);
  assert.match(turn.raw, new RegExp(`"resourceId":"${third}"`, "u"), turn.raw.slice(0, 900));
});

test("BF-08 «بدي أشتريها» is the thing on screen and «احكيلي أكثر عن الأول» its details: neither is a name to look for", async () => {
  const found = await guest("ابحث عن سماعات");
  const [first, second] = found.context.resourceIds;
  assert.ok(second, "two results at least");
  for (const [said, id] of [["احكيلي أكثر عن الأول", first], ["خبرني عن الثانية", second], ["بدي أعرف أكثر عن العرض الثاني", second]] as const) {
    const told = await guest(said, found.context);
    assert.deepEqual(told.context.resourceIds, [id], said);
    const bought = await guest("بدي أشتريها", told.context);
    assert.deepEqual([bought.requiresAuth, bought.card?.surface, bought.card?.resourceIds], [true, "AUTH", [id]], bought.body);
  }
  assert.match((await guest("احكيلي أكثر عن العاشر", { ...found.context, resourceIds: [first, second] })).body, /لا يوجد عرض رقم 10/u);
  for (const said of ["بدي أشتريها", "أريد أن أشتريها", "بدي إياها"]) {
    assert.match((await guest(said, found.context)).body, /أي عرض تريد/u, said);
    const nothing = await guest(said);
    assert.match(nothing.body, /لا أرى نتائج/u, said);
    assert.deepEqual(nothing.blocks, [], said);
  }

  const buyer = await newBuyer();
  const conversation = (await request("/ai/conversations", "POST", { title: "شراء" }, buyer.cookie)).data;
  const say = async (message: string) => (await request(`/ai/conversations/${conversation.id ?? conversation.conversation.id}/turns`, "POST", { message }, buyer.cookie)).raw;
  await say("ابحث عن سماعات");
  assert.match(await say("بدي أشتريها"), /أي عرض تقصد/u);
  const told = await say("احكيلي أكثر عن الأول");
  assert.match(told, /"presentation":"DETAILS"/u, told.slice(0, 900));
  const bought = await say("بدي أشتريها");
  assert.match(bought, /هذه بطاقة طلبك/u, bought.slice(0, 900));
  assert.doesNotMatch(bought, /لا يوجد «/u);
});

test("BF-13 a visitor's search card enters the account with the conversation, from live listings only, once", async () => {
  const found = await guest("ابحث عن سماعات");
  const buyer = await newBuyer();
  const [asked, reply] = [randomUUID(), randomUUID()];
  const [real] = found.context.resourceIds;
  const body = {
    handoffId: randomUUID(), userId: buyer.data.user.id, marketId: "JO",
    messages: [{ id: asked, actor: "USER", body: "ابحث عن سماعات" }, { id: reply, actor: "ASSISTANT", body: "وجدت نتائج" }],
    cards: [{ messageId: reply, resourceIds: [real, "no-such-listing"], searchState: { search: "سماعات", filters: [] } }, { messageId: asked, resourceIds: [real] }],
  };
  const moved = await request("/ai/conversations/guest-handoff", "POST", body, buyer.cookie);
  assert.equal(moved.status, 201, moved.raw);
  const shown = (messages: any[]) => messages.map((row) => (row.blocks ?? []).map((block: any) => block.payload.listings.map((item: any) => item.id)));
  assert.deepEqual(shown(moved.data.messages), [[], [[real]]]);
  assert.equal((await request("/ai/conversations/guest-handoff", "POST", body, buyer.cookie)).status, 200);
  const read = await request(`/ai/conversations/${moved.data.conversation.id}`, "GET", undefined, buyer.cookie);
  assert.deepEqual(shown(read.data.messages), [[], [[real]]]);
  // The card is the conversation's own result: «الأول» is the listing it shows.
  const opened = await request(`/ai/conversations/${moved.data.conversation.id}/turns`, "POST", { message: "احكيلي أكثر عن الأول" }, buyer.cookie);
  assert.match(opened.raw, new RegExp(`"resourceIds":\\["${real}"\\]`, "u"), opened.raw.slice(0, 600));
});

test("BF-14 a stored reply keeps no sign-in link that has ended", () => {
  const body = "- [ادخل كمشترٍ](https://example.test/api/auth/trial/abc)";
  const at = new Date("2026-12-28T06:00:00Z");
  assert.equal(withoutEndedTrialLinks(body, at, new Date("2026-12-28T06:30:00Z")), body);
  assert.doesNotMatch(withoutEndedTrialLinks(body, at, new Date("2026-12-28T07:00:00Z")), /auth\/trial/u);
  assert.equal(withoutEndedTrialLinks("مرحبا", at, new Date("2027-12-28T07:00:00Z")), "مرحبا");
});

test("BF-09 a place names its city once", () => {
  assert.equal(placeLine("خلدا، عمان", "عمان"), "خلدا، عمان");
  assert.equal(placeLine("عمان", "عمان"), "عمان");
  assert.equal(placeLine(undefined, " إربد "), "إربد");
});

test("BF-02 a product that is not on sale is said so; the thing asked for comes before what it comes with", async () => {
  for (const said of ["هاتف", "ابحث عن هاتف"]) {
    const reply = await guest(said);
    assert.deepEqual(reply.titles, [], said);
    assert.match(reply.body, /لا يوجد «هاتف»/u);
  }
  assert.deepEqual((await guest("حذاء رياضي")).titles, ["حذاء رياضي"], "a bare product needs no model");
  const cheap = await guest("سماعة رخيصة");
  assert.ok(cheap.titles.length > 5 && cheap.titles.every((title: string) => title.startsWith("سماعات")), cheap.titles.join());
  const prices = cheap.listings.map((row: any) => Number(row.unitPrice));
  assert.deepEqual(prices, [...prices].sort((a, b) => a - b));
  const bluetooth = await guest("ابحث عن سماعة بلوتوث رخيصة");
  assert.match(bluetooth.body, /«بلوتوث»/u);
  assert.ok(bluetooth.titles[0].startsWith("سماعات"));
  assert.deepEqual(["سماعات لاسلكية", "ساعه مع سماعات", "حامل للسماعات", "ساعه ذكيه"].map((title) => titleRole(title, ["سماعات"])), ["ITEM", "WITH", "WITH", "ABSENT"]);
});

test("BF-03 «اربط متجري» is the store link; an address or a product is not", async () => {
  const reply = await guest("اربط متجري");
  assert.deepEqual([reply.requiresAuth, reply.card?.surface, reply.titles.length], [true, "AUTH", 0]);
  assert.match(reply.body, /كونكت/u);
  for (const said of ["اربط متجري", "أريد ربط متجري", "بدي أربط موقعي", "كيف أربط متجري مع جاسم؟"]) assert.ok(connectJoinIntent(said), said);
  for (const said of ["اربط متجري https://shop.example", "أريد رباط حذاء", "متجري", "اربط الطلب بالسائق"]) assert.ok(!connectJoinIntent(said), said);
  // The business card opens on the section named; everyday requests with the same words do not.
  for (const [said, section] of [["كتالوج كونكت", "CATALOG"], ["اعرض كتالوج متجري", "CATALOG"], ["غيّر وضع المشاركة", "MODE"], ["اتفاقيات كونكت", "AGREEMENTS"], ["اعرض لي تقارير كونكت", "REPORTS"], ["فريق كونيكت", "TEAM"]] as const) assert.equal(connectStoreSection(said), section, said);
  for (const said of ["جهز اتفاق", "اتفاق مع البائع", "تقرير مبيعاتي", "أبي فريق تنظيف", "ابحث عن كتالوج ملابس", "شارك موقعي"]) assert.equal(connectStoreSection(said), undefined, said);
});

test("BF-04 a closed market is kept as chosen, and the visitor's page is told which open one to offer", async () => {
  await db.update(markets).set({ isActive: false, status: "DISABLED" }).where(eq(markets.id, "IQ"));
  const me = (await request("/auth/me", "GET", undefined, "bdinar_guest_market=IQ")).data;
  assert.deepEqual([me.marketId, me.guestDefaultMarketId], ["IQ", "JO"]);
});

test("BF-05 an ad never repeats a result on screen, and the strip follows the search", async () => {
  const ads = async (slot: string, query = "") => (await request(`/ads/placements?slot=${slot}${query}`, "GET", undefined, JO)).data.cards.map((card: any) => card.listingId);
  const search = (words: string) => `&q=${encodeURIComponent(words)}`;
  assert.deepEqual(await ads("TOP_BAR"), ["demo-market-camera"]);
  assert.deepEqual(await ads("TOP_BAR", search("سماعات")), [], "a camera is no answer to headphones");
  assert.deepEqual(await ads("TOP_BAR", search("كاميرا")), ["demo-market-camera"]);
  assert.deepEqual(await ads("TOP_BAR", `${search("كاميرا")}&shown=demo-market-camera`), [], "already in the results");
  for (const slot of ["HERO", "SIDEBAR"]) {
    const all = await ads(slot);
    assert.ok(all.length, slot);
    assert.ok(!(await ads(slot, `&shown=${all[0]}`)).includes(all[0]), slot);
  }
  // What the home banner advertises is no search: the sidebar still shows the market's other ads.
  const [banner, sidebar] = [await ads("HERO"), await ads("SIDEBAR")];
  assert.deepEqual(await ads("SIDEBAR", `&shown=${banner.join(",")}`), sidebar.filter((id: string) => !banner.includes(id)));
});

test("BF-06 a model without a per-call effort is not sent one", () => {
  const gateway = (provider: string, perCallReasoningEffort?: boolean) => ({ providerInfo: { provider }, perCallReasoningEffort }) as never;
  assert.equal(effortFor(gateway("OPENROUTER"), "high"), undefined);
  assert.equal(effortFor(gateway("OPENROUTER", true), "high"), "high");
});

test("BF-07 a visitor who chose no market is answered in the open default one; only a closed one asks", async () => {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "KW"));
  const say = async (message: string) => (await request("/ai/preview", "POST", { message, marketId: "JO" })).data;
  const found = await say("ابحث عن سماعات");
  assert.equal(found.blocks[0].type, "LISTING_RESULTS", JSON.stringify(found).slice(0, 400));
  assert.match(found.body, /سوق الأردن/u);
  assert.doesNotMatch(JSON.stringify(await say("بدي أبيع كاميرا")), /MARKET_SELECTOR/u);
  await db.update(markets).set({ isActive: false, status: "COMING_SOON" }).where(eq(markets.id, "JO"));
  assert.equal((await say("ابحث عن سماعات")).blocks[0].payload.surface, "MARKET_SELECTOR");
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
});

test("BF-11 «بدور على …» and «أرخص …» find what the bare words find; other sentences keep their route", async () => {
  const bare = (await guest("سماعات")).titles;
  assert.ok(bare.length > 1);
  for (const said of ["بدور على سماعات", "عم بدوّر على سماعات", "ادور على سماعات", "أنا بدور عن سماعات؟"]) assert.deepEqual((await guest(said)).titles, bare, said);
  const cheapest = (await guest("أرخص سماعات")).listings.map((row: any) => Number(row.unitPrice));
  assert.ok(cheapest.length > 1 && cheapest[0] === Math.min(...cheapest), String(cheapest));
  for (const said of ["أرخص واحد", "الأرخص", "أرخص من 100", "ارخص اعلان عندكم", "بدور", "كرسي مكتب"]) assert.equal(lookingFor(said), undefined, said);
});

test("BF-12 with results on screen every ad space is about them; «أخرى» is no category", async () => {
  const ads = async (slot: string, query = "") => (await request(`/ads/placements?slot=${slot}${query}`, "GET", undefined, JO)).data.cards.map((card: any) => card.listingId);
  const q = (words: string, shown: string) => `&results=1&q=${encodeURIComponent(words)}&shown=${shown}`;
  assert.ok((await ads("HERO")).includes("demo-market-bike"), "before any search the market's own ads");
  for (const slot of ["HERO", "SIDEBAR", "TOP_BAR", "STORE_BOOST", "FEATURED_STORE"]) {
    const shown = await ads(slot, q("كنبة", "demo-market-sofa"));
    assert.ok(!shown.some((id: string) => ["demo-market-bike", "demo-market-camera"].includes(id)), `${slot}: ${shown}`);
  }
  assert.ok((await ads("HERO", q("دراجة", "demo-market-sofa"))).includes("demo-market-bike"), "the thing searched for");
  // The same category is not the same thing: an ad for another kind of goods is no answer to the words.
  const [camera] = await db.select().from(offers).where(eq(offers.id, "demo-market-camera"));
  const category = (camera!.data as { categoryId?: string }).categoryId;
  const [sofa] = await db.select().from(offers).where(eq(offers.id, "demo-market-sofa"));
  await db.update(offers).set({ data: { ...(sofa!.data as object), categoryId: category } as never }).where(eq(offers.id, sofa!.id));
  for (const slot of ["HERO", "SIDEBAR"]) assert.deepEqual(await ads(slot, q("كنبة", "demo-market-sofa")), [], slot);
  await db.update(offers).set({ data: sofa!.data }).where(eq(offers.id, sofa!.id));
  // A search that found nothing gets no unrelated ad either.
  assert.deepEqual(await ads("HERO", `&q=${encodeURIComponent("طيارة ورقية")}`), []);
  // An office chair and a bicycle both filed under «أخرى» are still unrelated.
  const [bike] = await db.select().from(offers).where(eq(offers.id, "demo-market-bike"));
  const [chair] = await db.select().from(offers).where(eq(offers.id, "demo-market-chair"));
  for (const row of [bike!, chair!]) await db.update(offers).set({ data: { ...(row.data as object), categoryId: "other" } as never }).where(eq(offers.id, row.id));
  try {
    assert.deepEqual(await ads("SIDEBAR", q("كرسي", "demo-market-chair")), []);
    assert.deepEqual(await ads("HERO", q("كرسي", "demo-market-chair")), []);
  } finally {
    for (const row of [bike!, chair!]) await db.update(offers).set({ data: row.data }).where(eq(offers.id, row.id));
  }
});

test("BF-13 an offer on a card further up names its own listing, and a visitor who buys gets the sign-up form", async () => {
  const buyer = await newBuyer();
  const opened = await request("/ai/conversations", "POST", {}, buyer.cookie);
  const id = opened.data.conversation?.id ?? opened.data.id;
  const [camera] = await db.select().from(offers).where(eq(offers.id, "demo-market-camera"));
  const title = (camera!.data as { title: string }).title;
  await request(`/ai/conversations/${id}/turns`, "POST", { message: "ابحث عن سماعات" }, buyer.cookie);
  const asked = await request(`/ai/conversations/${id}/turns`, "POST", { message: `قدّم عرض سعر على «${title}»` }, buyer.cookie);
  assert.match(asked.raw, /"resourceId":"demo-market-camera"/u, asked.raw.slice(0, 900));
  assert.match(asked.raw, /"offerAmount":\{"currencyCode":"JOD"/u);
  const unknown = await request(`/ai/conversations/${id}/turns`, "POST", { message: "قدّم عرض سعر على «شيء غير موجود»" }, buyer.cookie);
  assert.doesNotMatch(unknown.raw, /"offerAmount"/u);
  const alone = await guest("اشتري هذا", { resourceIds: ["demo-market-camera"] });
  assert.deepEqual([alone.card?.surface, alone.card?.authMode, alone.card?.resourceIds], ["AUTH", "REGISTER", ["demo-market-camera"]]);
  const offer = await guest("قدّم عرض سعر", { resourceIds: ["demo-market-camera"] });
  assert.deepEqual([offer.card?.surface, offer.card?.resourceIds], ["AUTH", ["demo-market-camera"]]);
});
