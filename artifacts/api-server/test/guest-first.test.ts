/**
 * Guest-first (owner directive): a guest prepares a real listing draft with Jassim before any
 * account, and publishing needs one. The draft lives in the guest's browser; the server treats
 * it as the guest's own words every turn. Nothing here calls a model.
 *   GF-D1 a sale request starts a real draft with the guest's own facts, no account and no listing
 *   GF-D2 the browser's copy is re-validated: images, phone and «server fact» claims never pass
 *   GF-D3 «انشره» on a finished draft asks for a free account, with the reason, and publishes nothing
 *   GF-D4 at sign-in the same draft returns (fresh id, server-built review), once, unpublished
 *   GF-D5 a guest cannot reach any write directly through the API
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { aiUiBlocks, db, offers, smartStoreCards } from "@workspace/db";
import app from "../src/app";
import { operationStateFor } from "../src/ai/operation-state";
import { getModelGatewayCallCount } from "../src/ai/model-gateway";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
// Contact-first release: this suite exercises the dormant cart/checkout module (owner decision 05/12).
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
process.env.VITE_BDINAR_COMMERCE_MODE = "CHECKOUT"; // the web build offers the dormant cart too

requireSafeReplitDevelopmentDatabase("BDINAR_SC06_ACCEPTANCE");

const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
const runId = `gf${randomUUID().replaceAll("-", "").slice(0, 6)}`;
let ipSequence = 0;

async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(method !== "GET" ? { "Content-Type": "application/json", origin: base.replace("/api", "") } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      "X-Forwarded-For": `198.24.${Math.floor(ipSequence / 250)}.${(ipSequence++ % 250) + 1}`,
    },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const raw = await response.text();
  let data: any;
  try { data = raw ? JSON.parse(raw) : undefined; } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}

const phoneBase = 51_700_000 + ((Date.now() + process.pid) % 90_000);
let phoneOffset = 0;
async function register(label: string) {
  const phoneNumber = String(phoneBase + 3 * phoneOffset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Gf-${randomUUID().slice(0, 12)}!`;
  const registered = await request("/auth/register", "POST", {
    displayName: `DINAR GF ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password,
    confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken,
  });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id as string, cookie: registered.cookie };
}

const chosen = await request("/account/market", "PATCH", { marketId: "JO" });
assert.equal(chosen.status, 200, chosen.raw);
const guest = chosen.cookie;
const preview = async (message: string, sellDraft?: unknown) => {
  const before = getModelGatewayCallCount();
  const response = await request("/ai/preview", "POST", { message, marketId: "JO", ...(sellDraft ? { sellDraft } : {}) }, guest);
  assert.equal(response.status, 200, `${message}: ${response.raw}`);
  assert.equal(getModelGatewayCallCount() - before, 0, `no model call for «${message}»`);
  return response.data;
};
const sellOf = (data: any) => data.blocks?.find((block: any) => block.payload?.surface === "SELL")?.payload;
const offersCount = async () => Number((await db.select({ n: sql<number>`count(*)` }).from(offers))[0]!.n);

let started: any;
let listingsBefore = 0;

await test("GF-D1 a sale request starts a real draft with the guest's own facts", async () => {
  listingsBefore = await offersCount();
  const data = await preview(`ابي ابيع كاميرا كانون ${runId} مستعملة بسعر 200 دينار`);
  started = sellOf(data);
  assert.ok(started?.draft, JSON.stringify(data).slice(0, 400));
  // Owner decision 2027-01-01: selling needs an account, so the answer is the sign-up button; the
  // guest's facts stay in the draft and continue after sign-in.
  assert.equal(data.requiresAuth, true);
  assert.deepEqual([data.blocks?.[0]?.payload?.surface, data.blocks?.[0]?.payload?.authMode], ["AUTH", "REGISTER"]);
  assert.match(data.body, /يحتاج حسابًا/);
  assert.doesNotMatch(data.body, /كيف تريد التسعير/);
  assert.match(String(started.draft.title ?? ""), /كانون/);
  assert.equal(String(started.draft.unitPrice ?? ""), "200");
  assert.ok(started.draftStep && started.draftStep !== "published");
  // The next answer continues the same draft (the browser returns it).
  const next = sellOf(await preview("مستعملة بحالة ممتازة مع الشاحن", { draft: started.draft, draftStep: started.draftStep }));
  assert.ok(next?.draft, "the draft continues");
  assert.equal(next.draft.draftId, started.draft.draftId, "the same draft, not a new one");
  assert.equal(await offersCount(), listingsBefore, "no listing row exists for a guest draft");
});

await test("GF-D2 the browser's copy is re-validated: images, phone and «server fact» claims never pass", async () => {
  const forged = {
    draft: {
      ...started.draft,
      imageUrls: ["/objects/someone-else/photo.jpg"],
      imageUrl: "/objects/someone-else/photo.jpg",
      contactPhone: "+96550000000",
      contactPreference: "LISTING_PHONE",
      sources: { title: "SERVER_FACT", unitPrice: "SERVER_FACT" },
    },
    draftStep: started.draftStep,
  };
  const next = sellOf(await preview("مستعملة", forged));
  assert.ok(next?.draft);
  assert.equal(next.draft.imageUrls, undefined);
  assert.equal(next.draft.imageUrl, undefined);
  assert.equal(next.draft.contactPhone, undefined);
  assert.notEqual(next.draft.contactPreference, "LISTING_PHONE");
  assert.ok(!Object.values(next.draft.sources ?? {}).includes("SERVER_FACT"), JSON.stringify(next.draft.sources));
  // Junk is refused, never trusted.
  const junk = await request("/ai/preview", "POST", { message: "مستعملة", marketId: "JO", sellDraft: { draft: { title: 5 }, draftStep: "price" } }, guest);
  assert.equal(junk.status, 200);
  assert.equal(sellOf(junk.data)?.draft?.title, undefined);
});

await test("GF-G1 a visitor's delivery, job and plans asks get their own answer and the sign-up card, not a product search", async () => {
  for (const [message, pattern] of [
    ["أبي توصيل غرض من عمان للزرقاء", /التوصيل/],
    ["ابغى مندوب يوصل طلب لبيت اهلي", /التوصيل/],
    ["أبحث عن وظيفة محاسب في عمان", /وظيفة/],
    ["نحتاج موظف مبيعات", /وظيفة/],
  ] as const) {
    const data = await preview(message);
    assert.deepEqual([data.blocks?.[0]?.payload?.surface, data.blocks?.[0]?.payload?.authMode], ["AUTH", "REGISTER"], message);
    assert.match(data.body, pattern, message);
    assert.equal(data.requiresAuth, true, message);
  }
  const plans = await preview("شو الباقات والأسعار عندكم؟");
  assert.deepEqual([plans.blocks?.[0]?.payload?.surface, plans.blocks?.[0]?.payload?.authMode], ["AUTH", "REGISTER"]);
  assert.match(plans.body, /المجانية|مجاني/);
  assert.doesNotMatch(plans.body, /يُنفَّذ باسمك/);
  // Not every «توصيل» or «وظيفة» is an ask: a product search and a how-to stay what they were.
  for (const message of ["ابي ايفون 13 مع توصيل", "كيف اكتب سيرة ذاتية لوظيفة", "ساعدني في عمل خطة"]) {
    const data = await preview(message);
    assert.notEqual(data.blocks?.[0]?.payload?.authMode === "REGISTER" && /التوصيل يُطلب|البحث عن وظيفة/.test(data.body), true, message);
  }
});

await test("GF-P1 a visitor who asks to subscribe gets the sign-up card, not a search or an empty answer", async () => {
  for (const message of ["بدي اشترك مع جاسم في خطة برو او جو", "أريد أن أشترك"]) {
    const data = await preview(message);
    assert.deepEqual([data.blocks?.[0]?.payload?.surface, data.blocks?.[0]?.payload?.authMode], ["AUTH", "REGISTER"], message);
    assert.match(data.body, /للاشتراك/);
  }
});

await test("GF-P2 a visitor who speaks of their own allowance or plan is asked to sign in", async () => {
  for (const message of ["جاسم رصيد إعلاناتي انتهى", "جدد اشتراكي"]) {
    const data = await preview(message);
    assert.deepEqual([data.blocks?.[0]?.payload?.surface, data.blocks?.[0]?.payload?.authMode], ["AUTH", "LOGIN"], message);
    assert.match(data.body, /محفوظان في حسابك/);
  }
});

await test("GF-D3 «انشره» on a finished draft asks for a free account and publishes nothing", async () => {
  const finished = { draft: { ...started.draft }, draftStep: "review" };
  const data = await preview("انشره", finished);
  assert.equal(data.requiresAuth, true);
  assert.equal(data.blocks?.[0]?.payload?.surface, "AUTH");
  assert.match(data.body, /أنشئ حسابك المجاني/);
  assert.match(data.body, /تؤكد النشر بنفسك/);
  assert.equal(await offersCount(), listingsBefore, "nothing was published");
});

await test("GF-D4 at sign-in the same draft returns once, unpublished, with a server-built review", async () => {
  const seller = await register("Seller");
  const handoffId = randomUUID();
  const body = {
    handoffId,
    userId: seller.id,
    marketId: "JO",
    messages: [
      { id: randomUUID(), actor: "USER", body: `ابي ابيع كاميرا كانون ${runId}` },
      { id: randomUUID(), actor: "ASSISTANT", body: "جهّزت مسودة الإعلان" },
    ],
    draft: { draft: { ...started.draft, sources: { title: "SERVER_FACT" } }, draftStep: "review" },
  };
  const moved = await request("/ai/conversations/guest-handoff", "POST", body, seller.cookie);
  assert.ok([200, 201].includes(moved.status), moved.raw);
  const conversationId = (moved.data.conversation?.id ?? moved.data.id) as string;
  const rows = await db.select().from(aiUiBlocks).where(and(eq(aiUiBlocks.conversationId, conversationId), sql`${aiUiBlocks.payload} ->> 'surface' = 'SELL'`));
  const all = await db.select({ payload: aiUiBlocks.payload }).from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, conversationId));
  assert.equal(rows.length, 1, `moved=${JSON.stringify(moved.data).slice(0, 300)} blocks=${JSON.stringify(all.map((row) => (row.payload as any).surface ?? Object.keys(row.payload as any)))}`);
  const payload = rows[0]!.payload as any;
  assert.match(String(payload.draft.title), /كانون/);
  assert.notEqual(payload.draft.draftId, started.draft.draftId, "a fresh draft id");
  assert.ok(payload.draftReview, "the review is rebuilt by the server");
  assert.ok(!Object.values(payload.draft.sources ?? {}).includes("SERVER_FACT"));
  // A retried handoff restores nothing twice.
  const again = await request("/ai/conversations/guest-handoff", "POST", body, seller.cookie);
  assert.ok([200, 201].includes(again.status), again.raw);
  const after = await db.select().from(aiUiBlocks).where(and(eq(aiUiBlocks.conversationId, conversationId), sql`${aiUiBlocks.payload} ->> 'surface' = 'SELL'`));
  assert.equal(after.length, 1);
  // The account sees the draft in its conversation and nothing is published.
  const read = await request(`/ai/conversations/${conversationId}`, "GET", undefined, seller.cookie);
  assert.equal(read.status, 200, read.raw);
  assert.ok((read.data.messages as any[]).some((message) => message.blocks?.some((block: any) => block.payload?.surface === "SELL" && block.payload?.draftReview)));
  assert.equal(await offersCount(), listingsBefore, "signing in published nothing");
  // B3: the restored draft is the conversation's open operation, read from its rows.
  const state = await operationStateFor({ conversationId, actorId: seller.id, market: { id: "JO", currencyCode: "JOD", minorUnitScale: 3 } });
  assert.match(String((state?.openListingDraft as any)?.title ?? ""), /كانون/, JSON.stringify(state));
  assert.equal((state?.openListingDraft as any)?.step, "review");
  // Another account sees none of it.
  const stranger = await register("Stranger");
  const foreign = await operationStateFor({ conversationId, actorId: stranger.id, market: { id: "JO", currencyCode: "JOD", minorUnitScale: 3 } });
  assert.equal(foreign?.openListingDraft, undefined, "another account never sees this draft");
  assert.equal(foreign?.pendingReview, undefined);
  assert.equal(foreign?.acceptedAgreements, undefined);
});

await test("GF-D5 a guest cannot reach any write directly through the API", async () => {
  for (const [path, method, body] of [
    ["/listings", "POST", { title: "x" }],
    ["/cart", "PUT", { marketId: "JO", items: [] }],
    ["/orders", "POST", { listingId: randomUUID(), quantity: 1, fulfilmentType: "PICKUP", idempotencyKey: randomUUID() }],
    ["/ai/conversations", "POST", {}],
    ["/ai/conversations/guest-handoff", "POST", { handoffId: randomUUID(), userId: "x", marketId: "JO", messages: [] }],
    ["/smart-store/cards", "POST", {}],
  ] as const) {
    const response = await request(path, method, body, guest);
    assert.equal(response.status, 401, `${method} ${path}: ${response.status} ${response.raw.slice(0, 120)}`);
  }
});

await test("GF-S1 a guest explores a smart store: live prices, taps replayed by the server, nothing stored or added", async () => {
  const seller = await register("Store");
  const publish = async (title: string, price: string) => {
    const created = await request("/listings", "POST", {
      title: `${title} ${runId}`, description: `${title} للبيع ${runId} وصف للاختبار`, category: "إلكترونيات", categoryId: "electronics",
      area: "خلدا", city: "عمان", attributes: { condition: "جديد" }, unitPrice: price, inventoryMode: "LIMITED", availableQuantity: 5,
      fulfilmentType: "PICKUP", pricingMode: "FIXED", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
    }, seller.cookie);
    assert.equal(created.status, 201, created.raw);
    return created.data.id as string;
  };
  const first = await publish("سماعة لاسلكية", "30");
  const second = await publish("شاحن سريع", "12");
  // The guest's search results name the store their card shows.
  const found = await preview(`ابحث عن سماعة لاسلكية ${runId}`);
  const results = found.blocks?.find((block: any) => block.type === "LISTING_RESULTS")?.payload;
  assert.ok(results?.guestCard?.listingIds?.includes(first), JSON.stringify(results?.guestCard ?? found).slice(0, 300));
  const cardsBefore = Number((await db.select({ n: sql<number>`count(*)` }).from(smartStoreCards))[0]!.n);
  const cardId = randomUUID();
  const ask = async (events: unknown[] = []) => request("/smart-store/guest-cards", "POST", { cardId, listingIds: [first, second], understood: ["سماعة"], events }, guest);
  const opened = await ask();
  assert.equal(opened.status, 200, opened.raw);
  assert.equal(opened.data.card.cardId, cardId);
  const prices = JSON.stringify(opened.data.card);
  assert.match(prices, /"minor":30000|"minor":30\b|"amount":"30/, "the published price, from the server");
  // A tap is replayed by the server on a card rebuilt from live records.
  const grid = opened.data.card.sections.find((section: any) => section.kind === "PRODUCT_GRID");
  if (grid) {
    const tapped = await ask([{ type: "SELECT_PRODUCT", productId: second }]);
    assert.equal(tapped.status, 200, tapped.raw);
    assert.ok(tapped.data.card.revision > opened.data.card.revision, "the tap changed the server's card");
  }
  // The primary action is never applied for a guest; nothing is stored for a guest card.
  const primary = await ask([{ type: "PRIMARY_ACTION" }]);
  assert.equal(primary.status, 200, primary.raw);
  assert.equal(primary.data.card.revision, opened.data.card.revision, "adding to a cart is not a guest action");
  assert.equal(Number((await db.select({ n: sql<number>`count(*)` }).from(smartStoreCards))[0]!.n), cardsBefore, "no card row for a guest");
  // Unknown listings are refused, never invented.
  const unknown = await request("/smart-store/guest-cards", "POST", { cardId: randomUUID(), listingIds: [randomUUID()] }, guest);
  assert.notEqual(unknown.status, 200, unknown.raw);
  // The account card routes stay account-only.
  assert.equal((await request(`/smart-store/cards/${cardId}`, "GET", undefined, guest)).status, 401);
  assert.equal((await request(`/smart-store/cards/${cardId}/events`, "POST", { cardId, type: "PRIMARY_ACTION", revision: 1 }, guest)).status, 401);
});

server.close();
