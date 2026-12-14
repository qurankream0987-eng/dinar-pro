/**
 * Smart card engine — closure review of stage 1A (integrity under real requests).
 *   CI-01 twelve taps at the same revision at once: exactly one applies; the others get the current card
 *   CI-02 taps racing across revisions: the stored revision only moves forward, one step per applied tap
 *   CI-03 the server validates every choice: unknown option, unknown group, unavailable option, a single
 *         choice emptied, a client price, another person's card — nothing changes
 *   CI-04 a card with options is never added to the cart at a price other than the one shown (stage 1B)
 *   CI-05 the listing's price changed after the card was shown: nothing is added, the card is refreshed
 *         with the current price; the next tap adds it at that price
 * Fixture stores and prices are fictional test data. No network, no money.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, pool, smartStoreCards } from "@workspace/db";
import { SMART_STORE_FIXTURES } from "@workspace/api-zod/smart-store-card-fixtures";
import { SmartStoreCard } from "@workspace/api-zod/smart-store-card";
import app from "../src/app";
import { composeCard } from "../src/lib/card-engine";
import { applyCardEvent } from "../src/lib/smart-store-cards";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { uploadListingPhoto } from "./listing-photo-fixture";

// Contact-first release: this suite exercises the dormant cart/checkout module (owner decision 05/12).
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
process.env.VITE_BDINAR_COMMERCE_MODE = "CHECKOUT"; // the web build offers the dormant cart too

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const base = `${origin}/api`;

async function call(path: string, cookie: string, body?: unknown) {
  const response = await fetch(base + path, { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json", origin, cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data, text };
}
let counter = 0;
async function register(name: string) {
  const response = await fetch(base + "/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ displayName: name, phoneCountryCode: "+962", phoneNumber: `79${(Date.now() % 1_000_000).toString().padStart(6, "0")}${counter++ % 10}`, accountCountry: "JO", password: "card-integrity-local-1", confirmPassword: "card-integrity-local-1", acceptTerms: true }),
  });
  const data: any = await response.json();
  assert.equal(response.status, 201, JSON.stringify(data));
  return { id: data.user.id as string, cookie: response.headers.getSetCookie().find((value) => value.startsWith("bdinar_session="))!.split(";")[0]! };
}
async function stored(ownerUserId: string, fixture: SmartStoreCard) {
  const card = composeCard({ ...structuredClone(fixture), cardId: randomUUID(), revision: 1 });
  await db.insert(smartStoreCards).values({ id: card.cardId, ownerUserId, marketId: "JO", conversationId: null, messageId: null, revision: 1, card });
  return card;
}
const readStored = async (id: string) => SmartStoreCard.parse((await db.select().from(smartStoreCards).where(eq(smartStoreCards.id, id)))[0]!.card);
const cartCount = async (userId: string) => (await pool.query("select coalesce(sum(ci.quantity),0)::int n from cart_items ci join carts c on c.id=ci.cart_id where c.user_id=$1", [userId])).rows[0].n as number;

const buyer = await register("مشتري سلامة البطاقات");
const stranger = await register("غريب سلامة البطاقات");
const seller = await register("بائع سلامة البطاقات");

await test("CI-01 twelve taps at the same revision at once: exactly one applies", async () => {
  const card = await stored(buyer.id, SMART_STORE_FIXTURES.FOOD);
  const options = ["pickles", "cheese", "sauce"];
  const results = await Promise.all(
    Array.from({ length: 12 }, (_, index) => call(`/smart-store/cards/${card.cardId}/events`, buyer.cookie, { type: "SELECT_OPTION", cardId: card.cardId, revision: 1, groupId: "custom", optionId: options[index % 3], selected: index % 2 === 0 })),
  );
  const applied = results.filter((result) => result.status === 200 && result.data.applied);
  const refused = results.filter((result) => result.status === 409);
  assert.equal(applied.length, 1, results.map((result) => result.status).join(","));
  assert.equal(refused.length, 11);
  for (const result of refused) assert.equal(result.data.card.revision, 2, "the refused taps get the current card");
  const final = await readStored(card.cardId);
  assert.equal(final.revision, 2);
  assert.deepEqual(final, SmartStoreCard.parse(applied[0]!.data.card), "what the winner saw is what is stored");
});

await test("CI-02 taps racing across revisions: the stored revision only moves forward", async () => {
  const card = await stored(buyer.id, SMART_STORE_FIXTURES.FOOD);
  let revision = 1;
  const seen: number[] = [];
  // Three waves; in each, several taps race at the revision the client last knew.
  for (let wave = 0; wave < 3; wave += 1) {
    const results = await Promise.all(
      [1, 2, 3, 4].map((quantity) => call(`/smart-store/cards/${card.cardId}/events`, buyer.cookie, { type: "SET_QUANTITY", cardId: card.cardId, revision, productId: "p-burger", quantity: quantity + wave })),
    );
    const applied = results.filter((result) => result.status === 200 && result.data.applied);
    assert.equal(applied.length, 1, `wave ${wave}`);
    revision = applied[0]!.data.card.revision;
    seen.push(revision);
    const stale = results.find((result) => result.status === 409);
    assert.ok(stale && stale.data.card.revision === revision, "a stale reply carries the newest card, never an older one");
  }
  assert.deepEqual(seen, [2, 3, 4]);
  const final = await readStored(card.cardId);
  assert.equal(final.revision, 4);
  const quantity = Number((final.sections.find((section) => section.kind === "VARIANT_PICKER" && section.style === "STEPPER") as any).options[0].label);
  assert.equal(final.quote!.total.minor, (final.quote!.lines.filter((line) => !line.label.startsWith("×")).reduce((sum, line) => sum + line.amount.minor, 0)) * quantity, "the stored total matches the stored selection");
});

await test("CI-03 the server validates every choice; nothing from the client is trusted", async () => {
  const card = await stored(buyer.id, SMART_STORE_FIXTURES.FURNITURE);
  const tap = (event: Record<string, unknown>, cookie = buyer.cookie) => call(`/smart-store/cards/${card.cardId}/events`, cookie, { cardId: card.cardId, revision: 1, ...event });
  for (const event of [
    { type: "SELECT_OPTION", groupId: "color", optionId: "gold-free", selected: true },
    { type: "SELECT_OPTION", groupId: "no-such-group", optionId: "navy", selected: true },
    { type: "SELECT_OPTION", groupId: "color", optionId: "navy", selected: false },
  ]) {
    const result = await tap(event);
    assert.equal(result.status, 200, result.text);
    assert.equal(result.data.applied, false, JSON.stringify(event));
  }
  assert.equal((await tap({ type: "SELECT_OPTION", groupId: "color", optionId: "navy", selected: true, price: 1 })).status, 400, "a client price is refused");
  assert.equal((await tap({ type: "SELECT_OPTION", groupId: "color", optionId: "navy", selected: true }, stranger.cookie)).status, 404, "another person's card");
  assert.equal((await readStored(card.cardId)).revision, 1, "nothing changed");
  // An unavailable option, and a single-choice group that cannot be emptied (pure, as the route applies it).
  const unavailable = structuredClone(card);
  (unavailable.sections.find((section) => section.kind === "VARIANT_PICKER") as any).options[1].available = false;
  assert.equal(applyCardEvent(unavailable, { type: "SELECT_OPTION", cardId: card.cardId, revision: 1, groupId: "color", optionId: "navy", selected: true }).changed, false);
  const single = composeCard({ ...structuredClone(SMART_STORE_FIXTURES.FOOD), sections: [...SMART_STORE_FIXTURES.FOOD.sections, { kind: "CUSTOMIZER", groupId: "patty", label: "نوع القطعة", multi: false, options: [{ id: "beef", label: "لحم", selected: true }, { id: "chicken", label: "دجاج", selected: false }] }] });
  assert.equal(applyCardEvent(single, { type: "SELECT_OPTION", cardId: single.cardId, revision: 1, groupId: "patty", optionId: "beef", selected: false }).changed, false, "a single choice is never emptied");
  const switched = applyCardEvent(single, { type: "SELECT_OPTION", cardId: single.cardId, revision: 1, groupId: "patty", optionId: "chicken", selected: true });
  assert.deepEqual((switched.card.sections.find((section) => section.kind === "CUSTOMIZER" && section.groupId === "patty") as any).options.map((option: any) => option.selected), [false, true]);
});

await test("CI-04 a card with options is never added to the cart at a price other than the one shown", async () => {
  const card = await stored(buyer.id, SMART_STORE_FIXTURES.FOOD);
  const result = await call(`/smart-store/cards/${card.cardId}/events`, buyer.cookie, { type: "PRIMARY_ACTION", cardId: card.cardId, revision: 1 });
  assert.equal(result.status, 409, result.text);
  assert.equal(result.data.code, "OPTIONS_NOT_SUPPORTED_YET");
  assert.equal(await cartCount(buyer.id), 0);
});

await test("CI-05 the price changed after the card was shown: refreshed, nothing added; then added at the new price", async () => {
  const created = await call("/listings", seller.cookie, {
    title: `سلعة سلامة البطاقة ${randomUUID().slice(0, 6)}`, description: "وصف تفصيلي لاختبار تغيّر السعر بعد عرض البطاقة", category: "أخرى", categoryId: "other",
    area: "الصويفية", city: "عمّان", attributes: {}, pricingMode: "FIXED", inventoryMode: "LIMITED", fulfilmentType: "PICKUP", unitPrice: "20", availableQuantity: 10, imageUrl: await uploadListingPhoto(base, seller.cookie), imageUrls: [], contactSharing: { phone: true, whatsapp: false }, clientRequestId: randomUUID(),
  });
  assert.equal(created.status, 201, created.text);
  const listingId = created.data.id as string;
  const issued = await call("/smart-store/cards", buyer.cookie, { listingIds: [listingId] });
  assert.equal(issued.status, 201, issued.text);
  const card = SmartStoreCard.parse(issued.data);
  const shown = card.quote!.total.minor;
  // The seller's price moves (stored state; the browser never sends a price).
  const moved = await pool.query("update offers set unit_price_minor = unit_price_minor / 20 * 25 where id = $1", [listingId]);
  assert.equal(moved.rowCount, 1);
  const refused = await call(`/smart-store/cards/${card.cardId}/events`, buyer.cookie, { type: "PRIMARY_ACTION", cardId: card.cardId, revision: 1 });
  assert.equal(refused.status, 409, refused.text);
  assert.equal(refused.data.priceChanged, true);
  assert.equal(await cartCount(buyer.id), 0, "nothing added at a price the buyer did not see");
  const fresh = SmartStoreCard.parse(refused.data.card);
  assert.equal(fresh.revision, 2);
  assert.equal(fresh.cardId, card.cardId);
  assert.equal(fresh.quote!.total.minor, shown / 20 * 25, "the card now shows the current price");
  assert.match(fresh.notice ?? "", /تغيّر السعر/);
  const added = await call(`/smart-store/cards/${card.cardId}/events`, buyer.cookie, { type: "PRIMARY_ACTION", cardId: card.cardId, revision: 2 });
  assert.equal(added.status, 200, added.text);
  assert.equal(added.data.addedToCart, 1);
  assert.equal(await cartCount(buyer.id), 1);
});

after(async () => {
  server.close();
  await pool.end();
});
