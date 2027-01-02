/**
 * Jassim's advice from its own stores (DINAR_JASSIM_STORE_ADVICE): after an ordinary answer, at most one
 * «قد يعجبك» card from Jassim's published products, organic only, and nothing when nothing fits.
 * Disposable local PostgreSQL only; the model is a scripted stub; no network.
 *
 *  SA-01 pure: the item words of a message; when a suggestion is due; which listing is chosen.
 *  SA-02 a matching product follows an ordinary answer once; the next answers get none (one at a time);
 *        nothing that fits → none; the person's own listing is never suggested; the flag off changes nothing.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, markets, messages, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const { default: app } = await import("../src/app");
const { adviceDue, adviceTokens, chooseListing, isConversationAnswer, STORE_ADVICE_MIN_GAP_MS } = await import("../src/lib/store-advice");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = Math.floor(Math.random() * 20_000);
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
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
const phoneBase = 51_600_000 + ((Date.now() + process.pid + 77) % 50_000);
let offset = 0;
type Actor = { id: string; cookie: string };
async function register(name: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Advice-${randomUUID().slice(0, 10)}!`;
  const registered = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id as string, cookie: registered.cookie };
}
// The model: an ordinary general-knowledge answer, whatever is asked.
app.locals.conversationModelGateway = {
  providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fx/advice" },
  async proposeToolCall() {
    return { id: "c", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "خذ معك ماءً كافيًا وملابس دافئة، وتأكد من الطقس قبل الخروج." }), usage: { inputTokens: 1, outputTokens: 1 } } as any;
  },
};
const conversation = async (who: Actor) => {
  const res = await request("/ai/conversations", "POST", {}, who.cookie);
  const conversationId = res.data.conversation?.id ?? res.data.id;
  return Object.assign(async (message: string) => {
    const r = await fetch(`${base}/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: who.cookie }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
    const raw = await r.text();
    const complete = raw.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((e) => e.type === "complete");
    assert.ok(complete, `${message}: ${raw.slice(0, 600)}`);
    const payload = complete.assistantMessage.blocks[0]?.payload ?? {};
    return { body: complete.assistantMessage.body as string, payload, raw };
  }, { conversationId });
};

test("SA-01 pure: words, timing and the choice", () => {
  const tokens = adviceTokens("شو بتنصحني آخذ معي لرحلة تخييم بالبر؟ خيمة وشو كمان؟");
  assert.ok(tokens.some((token) => token.startsWith("خيم")), tokens.join(","));
  assert.equal(tokens.includes("اخذ"), false);
  assert.deepEqual(adviceTokens("كيف حالك اليوم؟ شكرا"), []);
  assert.equal(adviceDue({ since: Infinity }), true, "never suggested");
  const now = Date.now();
  assert.equal(adviceDue({ since: 1, lastAt: new Date(now - 2 * STORE_ADVICE_MIN_GAP_MS) }, now), false, "too few answers since");
  assert.equal(adviceDue({ since: 9, lastAt: new Date(now - 60_000) }, now), false, "too soon");
  assert.equal(adviceDue({ since: 9, lastAt: new Date(now - 2 * STORE_ADVICE_MIN_GAP_MS) }, now), true);
  assert.equal(isConversationAnswer({ kind: "SURFACE", surface: "ADVICE", advice: { kind: "CONVERSATIONAL_RESPONSE", authority: "MODEL", scope: "GENERAL_KNOWLEDGE" } }), true);
  assert.equal(isConversationAnswer({ kind: "SURFACE", surface: "ADVICE", advice: { kind: "CONVERSATIONAL_RESPONSE", authority: "MODEL", scope: "ASSISTANT_TEXT", commercial: true } }), false, "a commercial turn has its own cards");
  assert.equal(isConversationAnswer({ kind: "SEARCH" }), false);
  const listing = (id: string, title: string, sellerId = "s") => ({ id, title, sellerId }) as any;
  const pool = [listing("a", "حقيبة ظهر"), listing("b", "خيمة رحلات كبيرة"), listing("c", "خيمة", "me")];
  assert.equal(chooseListing(pool, ["خيمه", "خيمة"], { actorId: "me", shown: new Set() })?.listing.id, "b", "never the person's own");
  assert.equal(chooseListing(pool, ["خيمة"], { shown: new Set(["b", "c"]) }), undefined, "never twice");
  assert.equal(chooseListing([listing("d", "ملابس شتوية دافئة")], ["خيمة"], { shown: new Set() }), undefined, "nothing fits, nothing shown");
});

test("SA-02 one organic suggestion after an ordinary answer, then none for a while", async () => {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const seller = await register("بائع الخيام");
  const buyer = await register("سائل الرحلة");
  const created = await request("/listings", "POST", {
    title: "خيمة رحلات لأربعة أشخاص", description: "للاختبار فقط", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: "45.000", inventoryMode: "LIMITED", availableQuantity: 5, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
  }, seller.cookie);
  assert.equal(created.status, 201, created.raw);
  const listingId = created.data.id as string;
  const ask = "شو بتنصحني آخذ معي لرحلة تخييم بالبر؟ خيمة وشو كمان؟";
  const previous = process.env.DINAR_JASSIM_STORE_ADVICE;
  try {
    process.env.DINAR_JASSIM_STORE_ADVICE = "true";
    const say = await conversation(buyer);
    const first = await say(ask);
    assert.equal(first.payload.advice?.scope, "GENERAL_KNOWLEDGE", first.raw.slice(0, 800));
    const card = first.payload.displaySurface;
    assert.equal(card?.testId, "jassim-store-advice", first.raw.slice(0, 1200));
    const item = card.sections.find((section: any) => section.type === "options").items[0];
    assert.equal(item.title, "خيمة رحلات لأربعة أشخاص");
    assert.equal(item.actions[0].path, `/listings/${listingId}`);
    assert.match(card.sections.find((section: any) => section.type === "notice").text, /وليس إعلانًا مدفوعًا/u);
    const [stored] = await db.select({ metadata: messages.metadata }).from(messages).where(eq(messages.conversationId, say.conversationId)).orderBy(messages.createdAt);
    assert.ok(stored);

    // One at a time: the next answers carry none.
    for (let turn = 0; turn < 2; turn += 1) assert.equal((await say(ask)).payload.displaySurface, undefined, `answer ${turn + 2}`);

    // Nothing fits: no card.
    assert.equal((await (await conversation(buyer))("كيف أتعلم العزف على العود؟")).payload.displaySurface, undefined);

    // The person's own listing is never suggested to them.
    assert.equal((await (await conversation(seller))(ask)).payload.displaySurface, undefined);

    // Flag off: nothing changes.
    delete process.env.DINAR_JASSIM_STORE_ADVICE;
    assert.equal((await (await conversation(buyer))(ask)).payload.displaySurface, undefined);
  } finally {
    if (previous === undefined) delete process.env.DINAR_JASSIM_STORE_ADVICE; else process.env.DINAR_JASSIM_STORE_ADVICE = previous;
  }
});

after(async () => {
  server.close();
  await pool.end();
});
