/**
 * Everyday wording of commands Jassim already has: orders, driver sign-up, subscription renewal, ad
 * prices, Connect, the Bird for one's own product, and searches with words that match no listing.
 * No model is contacted, and no sentence here acts without its own review.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, markets, pool } from "@workspace/db";
import app from "../src/app";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
Object.assign(process.env, { DINAR_DIRECT_ORDERS: "true", DINAR_PUSH: "true", BDINAR_BLOCK_MODEL_CALLS: "1", BDINAR_PROMOTIONS_ENABLED: "true", DINAR_JASSIM_ADS: "true", DINAR_CONNECT_ENABLED: "true", DINAR_CONNECT_STORE_LINK: "true", DINAR_CONNECT_LINK_FLOW: "true" });
delete process.env.BDINAR_COMMERCE_MODE;
delete process.env.DINAR_SALES_AGENT;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => { server.close(); await pool.end(); });
let ip = 0;
async function send(path: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(`${origin}/api${path}`, { method, headers: { "content-type": "application/json", origin, cookie, "X-Forwarded-For": `198.51.8.${(ip++ % 250) + 1}` }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const text = await r.text();
  let data: any;
  try { data = JSON.parse(text); } catch { /* an event stream */ }
  return { status: r.status, data, raw: text, text, headers: r.headers, cookie: r.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
async function account(name: string) {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const phoneNumber = `79${String((Date.now() * 3 + 7907 * ip++) % 10_000_000).padStart(7, "0")}`;
  const made = await send("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true });
  assert.equal(made.status, 201, made.text);
  await send("/account/market", "PATCH", { marketId: "JO" }, made.cookie);
  return { cookie: made.cookie, id: (made.data.user?.id ?? made.data.id) as string };
}
async function chat(cookie: string) {
  const made = (await send("/ai/conversations", "POST", {}, cookie)).data;
  const conv = made.id ?? made.conversation?.id;
  return async (message: string) => {
    const r = await send(`/ai/conversations/${conv}/turns`, "POST", { message, clientMessageId: randomUUID() }, cookie);
    const done = r.text.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => { try { return JSON.parse(l.slice(5)); } catch { return {}; } }).find((e: any) => e.type === "complete");
    const payload = (done?.assistantMessage?.blocks ?? [])[0]?.payload ?? {};
    return { body: String(done?.assistantMessage?.body ?? ""), n: payload.negotiation ?? {}, payload, raw: r.text };
  };
}
async function listing(cookie: string, title: string, unitPrice: string) {
  const photo = await uploadListingPhoto(`${origin}/api`, cookie);
  const body = { title: `${title}`, description: "منتج للاختبار فقط", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice, inventoryMode: "LIMITED", availableQuantity: 5, fulfilmentType: "PICKUP", imageUrl: photo, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321" };
  const made = await send("/listings", "POST", body, cookie);
  assert.equal(made.status, 201, made.text);
  return made.data.id as string;
}

test("the everyday sentence reaches the command it means", async () => {
  const seller = await account("بائع"), buyer = await account("مشتر");
  await listing(seller.cookie, "طاولة خشب", "80");
  await listing(seller.cookie, "عطر يومي", "20");
  await listing(seller.cookie, "غسالة", "120");
  const wrong: string[] = [];
  const expect = async (who: { cookie: string }, said: string, reply: RegExp, surface?: string) => {
    const answer = await (await chat(who.cookie))(said);
    if (!reply.test(answer.body) || (surface && answer.payload.surface !== surface)) wrong.push(`${said} → [${answer.payload.surface}] ${answer.body.slice(0, 160)}`);
    return answer;
  };
  for (const said of ["وين الطلبات اللي عندي؟", "شو الطلبات اللي وصلتني", "في طلبات جديدة؟"]) await expect(seller, said, /طلبات/u, "ORDERS_LIST");
  await expect(buyer, "بدي أسجل سائق توصيل عند جاسم", /بدأنا تسجيلك كسائق/u, "DRIVER_ONBOARDING");
  await expect(buyer, "فعّلني متاح", /تسجيلك كسائق/u, "DRIVER_AVAILABILITY");
  await expect(buyer, "ألغي التجديد التلقائي لاشتراكي", /لا يوجد اشتراك نشط/u);
  await expect(buyer, "بدي أقيّم البائع", /تقييم البائع غير متاح بعد/u);
  for (const said of ["أسعار الإعلانات", "شو أنواع الإعلانات وأسعارها؟", "بدي أعمل ترويج للطاولة"]) await expect(seller, said, /موضع|مواضع|الترويج/u, "PROMOTION");
  await expect(buyer, "بدي جاسم برو", /جاسم برو/u, "AI_PLANS");
  assert.equal((await import("../src/ai/spoken-commands")).spokenCommand("بدي أعمل ترويج للطاولة"), "روج الطاوله");
  const dear = await expect(buyer, "ابحث عن غسالة تحت 50 دينار", /لا يوجد ما يطابق طلبك ضمن هذا السعر. الأقرب «غسالة» بسعر 120/u);
  assert.deepEqual(dear.payload.listings, []);
  await expect(seller, "بدي جاسم الطائر لمنتجي", /لأي منتج تريد حملة جاسم الطائر/u);
  await expect(seller, "عندي شركة توصيل وبدي أسجلها في كونيكت", /رابط موقع شركتك/u);
  for (const said of ["متجري على شوبيفاي", "بدي أربط متجري", "عندي صالون حلاقة وبدي أربطه بجاسم"]) await expect(seller, said, /رابط متجرك/u);
  for (const [said, title] of [["شو في عروض حلوة على العطور؟", "عطر يومي"], ["بدي غسالة منيحة ورخيصة هسا", "غسالة"]] as const) {
    const found = await expect(buyer, said, /وجدت/u);
    if (!(found.payload.listings ?? []).some((item: { title: string }) => item.title === title)) wrong.push(`${said} did not find ${title}`);
  }
  assert.deepEqual(wrong, []);
});

test("a spoken sale keeps the named area and a clean description", async () => {
  const seller = await account("بائع");
  const draftOf = async (said: string) => (await (await chat(seller.cookie))(said)).payload.draft ?? {};
  const table = await draftOf("عندي طاولة سفرة للبيع بخلدا بـ 80 دينار");
  assert.deepEqual([table.area, table.city, table.description], ["خلدا، عمان", "عمان", undefined]);
  const asked = await (await chat(seller.cookie))("بدي أبيع كرسي مكتب مستعمل نظيف بـ 25 دينار بخلدا عندي 5 قطع");
  assert.doesNotMatch(asked.body, /صف المنتج/u);
  const chair = await draftOf("بدي أبيع كرسي مكتب مستعمل نظيف بـ 25 دينار 3 قطع");
  assert.deepEqual([chair.title, chair.description, chair.availableQuantity], ["كرسي مكتب مستعمل", "كرسي مكتب مستعمل — نظيف", "3"]);
});

test("a longer or different request keeps its own words", async () => {
  const { spokenCommand } = await import("../src/ai/spoken-commands");
  for (const said of [
    "بدي أبيع غسالة منيحة", "طلبات توظيف سائق", "أريد كتابة متجري على شكل قصة", "ألغي الطلب", "عندي متجر وبدي أسوق له أكثر",
    "شو في جديد عندي؟", "بدي حدا يصلح الغسالة هسا", "متجري على وشك الإغلاق", "كيف أصير سائق توصيل؟", "بدي",
  ])
    assert.equal(spokenCommand(said), said, said);
});
