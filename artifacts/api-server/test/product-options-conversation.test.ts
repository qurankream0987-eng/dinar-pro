/**
 * Product options in the unified conversation (seller journey), over real HTTP, runtime and database:
 *
 *   seller asks in Arabic → one card with the draft (no write) → the card saves the edited draft →
 *   the engine stores it with stable ids → the buyer's smart card shows those exact options and prices.
 *
 * Scripted model gateway (no provider, no outbound): options never need the model.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { db, offers, pool } from "@workspace/db";
import app from "../src/app";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const run = randomUUID().slice(0, 6);
app.locals.conversationModelGateway = {
  providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fx/options" },
  async proposeToolCall() {
    return {
      id: "c",
      name: "dinarConversationTurn",
      arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "تفضل." }),
      usage: { inputTokens: 100, outputTokens: 20 },
    } as any;
  },
} as ConversationModelGateway;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = 1;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  const response = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", "X-Forwarded-For": `203.0.121.${ipn++ % 250}`, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {
    data = undefined;
  }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 51_700_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Po-${randomUUID().slice(0, 12)}!`;
  const created = await request("/auth/register", "POST", { displayName: `Options ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(created.status, 201, created.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, created.cookie)).status, 200);
  return { id: created.data.user.id, cookie: created.cookie };
}
async function say(actor: Actor, conversationId: string, message: string) {
  const response = await fetch(`${base}/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: actor.cookie }, body: JSON.stringify({ message }) });
  const raw = await response.text();
  const done = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5))).find((event) => event.type === "complete");
  assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
  const block = (done.assistantMessage.blocks ?? [])[0] ?? {};
  return { body: String(done.assistantMessage.body), payload: block.payload ?? {} };
}

const seller = await account("seller");
const buyer = await account("buyer");
const created = await request("/listings", "POST", {
  title: `برغر اللحم ${run}`, description: "برغر للاختبار فقط", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
  attributes: {}, unitPrice: "2.000", inventoryMode: "LIMITED", availableQuantity: 20, fulfilmentType: "PICKUP", imageUrl: "", imageUrls: [],
}, seller.cookie);
assert.equal(created.status, 201, created.raw);
const listingId = created.data.id as string;
const conversationId = (await request("/ai/conversations", "POST", {}, seller.cookie)).data.id as string;
const storedOptions = async () =>
  (await db.select({ data: offers.data }).from(offers).where(and(eq(offers.id, listingId))).limit(1))[0]?.data as { options?: any } | undefined;

let previewId = "";

await test("PO-C1 the seller's words become one card, and nothing is stored before the seller saves", async () => {
  const turn = await say(seller, conversationId, "أريد إضافة خيارات لبرغر اللحم. الأحجام: صغير بدينارين، وسط بثلاثة، كبير بأربعة. الإضافات: جبنة بنصف دينار ولحم إضافي بدينار");
  const preview = turn.payload.optionsPreview;
  assert.ok(preview, `no options card: ${JSON.stringify(turn.payload).slice(0, 400)}`);
  assert.equal(preview.mode, "REVIEW");
  assert.equal(preview.status, "PENDING");
  assert.equal(preview.listingId, listingId);
  const sizes = preview.groups.find((group: any) => group.kind === "SIZE");
  assert.deepEqual(sizes.values.map((value: any) => [value.label, value.deltaMinor]), [["صغير", 0], ["وسط", 1000], ["كبير", 2000]]);
  assert.equal(sizes.required, true);
  const addons = preview.groups.find((group: any) => group.kind === "ADDON");
  assert.deepEqual(addons.values.map((value: any) => [value.label, value.deltaMinor]), [["جبنة", 500], ["لحم إضافي", 1000]]);
  assert.equal((await storedOptions())?.options, undefined, "the listing is untouched until the seller saves");
  previewId = preview.previewId;
});

await test("PO-C2 saving the card stores the edited draft through the engine", async () => {
  const groups = [
    { kind: "SIZE", label: "الحجم", selection: "SINGLE", required: true, values: [
      { label: "صغير", deltaMinor: 0, available: true },
      { label: "وسط", deltaMinor: 1000, available: true },
      { label: "كبير", deltaMinor: 2000, available: true },
      { label: "عائلي", deltaMinor: 3000, available: false },
    ] },
    { kind: "ADDON", label: "إضافات", selection: "MULTI", required: false, max: 2, values: [
      { label: "جبنة", deltaMinor: 500, available: true },
      { label: "لحم إضافي", deltaMinor: 1000, available: true },
    ] },
  ];
  const saved = await request(`/ai/options-previews/${previewId}`, "PUT", { groups }, seller.cookie);
  assert.equal(saved.status, 200, saved.raw);
  assert.equal(saved.data.status, "CONFIRMED");
  const stored = (await storedOptions())?.options;
  assert.equal(stored?.version, 1);
  assert.equal(stored.groups.length, 2);
  assert.equal(stored.groups[0].values.find((value: any) => value.label === "عائلي").available, false);
  assert.ok(stored.groups[0].values.every((value: any) => typeof value.id === "string" && value.id.length > 0), "the server assigns every value id");
});

await test("PO-C3 the buyer's card shows the seller's stored options and the server's prices", async () => {
  const issued = await request("/smart-store/cards", "POST", { listingIds: [listingId] }, buyer.cookie);
  assert.equal(issued.status, 201, issued.raw);
  const sections = issued.data.sections.filter((section: any) => section.kind === "CUSTOMIZER" || section.kind === "VARIANT_PICKER");
  const size = sections.find((section: any) => section.label === "الحجم");
  assert.ok(size, `no size section: ${JSON.stringify(issued.data.sections).slice(0, 300)}`);
  assert.deepEqual(size.options.map((option: any) => option.label), ["صغير", "وسط", "كبير", "عائلي"]);
  const family = size.options.find((option: any) => option.label === "عائلي");
  assert.equal(family.available, false, "a sold-out value is shown but cannot be chosen");
  assert.match(String(family.delta?.label ?? family.price?.label ?? ""), /3/, "the price comes from the server");
});

await test("PO-C4 reading the options later returns them as stored", async () => {
  const turn = await say(seller, conversationId, "اعرض لي خيارات هذا المنتج");
  const preview = turn.payload.optionsPreview;
  assert.ok(preview, "no options card");
  assert.equal(preview.mode, "READ");
  assert.deepEqual(preview.groups.map((group: any) => group.label), ["الحجم", "إضافات"]);
});

await test("PO-C5 an invalid draft is refused and the stored options do not change", async () => {
  const before = (await storedOptions())?.options;
  const refused = await request(`/ai/options-previews/${previewId}`, "PUT", { groups: [{ kind: "SIZE", label: "الحجم", selection: "SINGLE", required: true, values: [] }] }, seller.cookie);
  assert.equal(refused.status, 400, refused.raw);
  assert.deepEqual((await storedOptions())?.options, before);
});

await test("PO-C6 English input becomes the same card, with the seller's own words", async () => {
  const turn = await say(seller, conversationId, "Add options for this product: Flavour: Vanilla 0, Chocolate 0.5");
  const preview = turn.payload.optionsPreview;
  assert.ok(preview, `no options card: ${JSON.stringify(turn.payload).slice(0, 400)}`);
  const flavour = preview.groups.find((group: any) => group.kind === "CUSTOM");
  assert.equal(flavour.label, "Flavour", "a group the engine has no kind for keeps its own name");
  assert.deepEqual(flavour.values.map((value: any) => [value.label, value.deltaMinor]), [["Vanilla", 0], ["Chocolate", 500]]);
  const saved = await request(`/ai/options-previews/${preview.previewId}`, "PUT", { groups: preview.groups }, seller.cookie);
  assert.equal(saved.status, 200, saved.raw);
});

await test("PO-C7 another seller cannot save this seller's preview", async () => {
  const turn = await say(seller, conversationId, "اعرض لي خيارات هذا المنتج");
  const preview = turn.payload.optionsPreview;
  assert.ok(preview);
  const intruder = await account("intruder");
  const attempt = await request(`/ai/options-previews/${preview.previewId}`, "PUT", { groups: preview.groups }, intruder.cookie);
  assert.ok([403, 404].includes(attempt.status), `expected a refusal, got ${attempt.status}: ${attempt.raw}`);
});

await test("PO-C8 a review is refused once the product changed under it", async () => {
  const turn = await say(seller, conversationId, "اعرض لي خيارات هذا المنتج");
  const preview = turn.payload.optionsPreview;
  assert.ok(preview);
  // The seller edits the listing in another tab before confirming this card.
  await db.update(offers).set({ updatedAt: new Date() }).where(eq(offers.id, listingId));
  const stale = await request(`/ai/options-previews/${preview.previewId}`, "PUT", { groups: preview.groups }, seller.cookie);
  assert.equal(stale.status, 409, stale.raw);
  const replay = await request(`/ai/options-previews/${preview.previewId}`, "PUT", { groups: preview.groups }, seller.cookie);
  assert.equal(replay.status, 409, "a refused review stays refused");
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});
