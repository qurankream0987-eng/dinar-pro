/**
 * 1B — product options, server pricing, cart and checkout (docs/smart-card-engine/STAGE-1B-DESIGN-AR.md §10).
 *
 * Real HTTP against a local database: the seller defines options, the buyer chooses them on the
 * smart card (burger / mannequin / studio stages drawn only from those options), the server prices
 * every step with one function, the cart keeps each choice as its own line, and checkout re-prices
 * inside the order transaction and refuses any total the buyer did not confirm.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { cartItems, carts, db, markets, offers, orderItems, orders, pool } from "@workspace/db";
import { ListingOptions } from "@workspace/api-zod/product-options";
import { SmartStoreCard } from "@workspace/api-zod/smart-store-card";
import { buildListingOptions, priceSelection, selectionKeyOf } from "../src/lib/product-options";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
// Contact-first release: this suite exercises the dormant cart/checkout module (owner decision 05/12).
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
process.env.VITE_BDINAR_COMMERCE_MODE = "CHECKOUT"; // the web build offers the dormant cart too

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.61.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 51_300_000 + ((Date.now() + process.pid + 61) % 150_000);
let offset = 0;
async function register(name: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Opt-${randomUUID().slice(0, 10)}!`;
  const registered = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id as string, cookie: registered.cookie };
}
async function publish(seller: { cookie: string }, input: { title: string; description: string; categoryId: string; category: string; unitPrice: string; quantity?: number }) {
  const created = await request("/listings", "POST", {
    title: input.title, description: input.description, category: input.category, categoryId: input.categoryId, area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: input.unitPrice, inventoryMode: "LIMITED", availableQuantity: input.quantity ?? 20, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
  }, seller.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}
const event = (cookie: string, card: { cardId: string; revision: number }, body: Record<string, unknown>) =>
  request(`/smart-store/cards/${card.cardId}/events`, "POST", { cardId: card.cardId, revision: card.revision, ...body }, cookie);
const group = (card: any, label: string) => card.sections.find((section: any) => (section.kind === "CUSTOMIZER" || section.kind === "VARIANT_PICKER") && section.label === label);
const valueId = (options: any, groupLabel: string, label: string) => options.groups.find((g: any) => g.label === groupLabel).values.find((v: any) => v.label === label).id as string;

const BURGER = {
  groups: [
    { kind: "SIZE", label: "الحجم", selection: "SINGLE", required: true, values: [{ label: "صغير", deltaMinor: 0 }, { label: "وسط", deltaMinor: 500 }, { label: "كبير", deltaMinor: 1250 }] },
    { kind: "VARIANT", label: "نوع اللحم", selection: "SINGLE", required: true, values: [{ label: "لحم بقري", deltaMinor: 0 }, { label: "دجاج", deltaMinor: 0 }] },
    { kind: "ADDON", label: "إضافات", selection: "MULTI", required: false, max: 2, values: [{ label: "جبنة شيدر", deltaMinor: 350 }, { label: "خس", deltaMinor: 0 }, { label: "صوص خاص", deltaMinor: 150 }, { label: "بصل مكرمل", deltaMinor: 200, available: false }] },
  ],
};

// ─── Pure rules ─────────────────────────────────────────────────────────────────────────────────

await test("PO-01 priceSelection: one server function — required, availability, limits, foreign ids, stable key", () => {
  const options = buildListingOptions(BURGER as any, undefined, new Set());
  ListingOptions.parse(options);
  const size = (label: string) => valueId(options, "الحجم", label);
  const meat = valueId(options, "نوع اللحم", "دجاج");
  const cheese = valueId(options, "إضافات", "جبنة شيدر");
  const sauce = valueId(options, "إضافات", "صوص خاص");
  const lettuce = valueId(options, "إضافات", "خس");
  const onion = valueId(options, "إضافات", "بصل مكرمل");
  assert.deepEqual(priceSelection(undefined, 2500, []), { ok: true, unitMinor: 2500, baseMinor: 2500, deltaMinor: 0, key: "", selection: [], options: [] }, "a listing without options is its own price");
  const missing = priceSelection(options, 2500, [cheese]);
  assert.equal(missing.ok, false);
  assert.equal(!missing.ok && missing.code, "MISSING_REQUIRED");
  const priced = priceSelection(options, 2500, [size("كبير"), meat, cheese, sauce]);
  assert.ok(priced.ok);
  assert.equal(priced.ok && priced.unitMinor, 2500 + 1250 + 350 + 150, "base + the chosen differences");
  assert.equal(priced.ok && priced.options.length, 4);
  assert.equal(priceSelection(options, 2500, [sauce, cheese, meat, size("كبير")]).key, priced.key, "the key ignores order");
  assert.equal(priced.key, selectionKeyOf([cheese, sauce, meat, size("كبير")]));
  assert.equal((priceSelection(options, 2500, [size("كبير"), meat, onion]) as any).code, "VALUE_UNAVAILABLE", "a sold-out value is refused");
  assert.equal((priceSelection(options, 2500, [size("كبير"), meat, cheese, sauce, lettuce]) as any).code, "TOO_MANY", "the add-on maximum is enforced");
  assert.equal((priceSelection(options, 2500, [size("كبير"), size("صغير"), meat]) as any).code, "TOO_MANY", "a single choice holds one value");
  const other = buildListingOptions(BURGER as any, undefined, new Set());
  assert.equal((priceSelection(options, 2500, [valueId(other, "الحجم", "كبير"), meat]) as any).code, "UNKNOWN_VALUE", "another listing's value id is refused");
  assert.equal(priced.ok && priced.options.every((option) => Number.isInteger(option.deltaMinor) && option.deltaMinor >= 0), true);
});

await test("PO-02 definition: ids stay stable; a removed value still in a cart stays as unavailable; strict input", () => {
  const first = buildListingOptions(BURGER as any, undefined, new Set());
  const keepSize = first.groups[0]!;
  const removed = keepSize.values[2]!; // «كبير»
  const edited = buildListingOptions(
    { groups: [{ id: keepSize.id, kind: "SIZE", label: "الحجم", selection: "SINGLE", required: true, values: keepSize.values.slice(0, 2).map((value) => ({ id: value.id, label: value.label, deltaMinor: value.deltaMinor })) }] } as any,
    first,
    new Set([removed.id]),
  );
  const values = edited.groups[0]!.values;
  assert.deepEqual(values.slice(0, 2).map((value) => value.id), keepSize.values.slice(0, 2).map((value) => value.id), "existing ids kept");
  assert.equal(values.find((value) => value.id === removed.id)?.available, false, "kept for the cart that holds it, as unavailable");
  assert.throws(() => buildListingOptions({ groups: [{ id: "g-not-mine", kind: "SIZE", label: "x", selection: "SINGLE", required: true, values: [{ label: "a", deltaMinor: 0 }] }] } as any, first, new Set()), /معرّف/);
});

// ─── Real flow ──────────────────────────────────────────────────────────────────────────────────

await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const [seller, buyer, stranger] = await Promise.all(["مطعم الخيارات", "مشتري الخيارات", "غريب الخيارات"].map(register));
const burgerId = await publish(seller, { title: `برغر كلاسيك ${randomUUID().slice(0, 4)}`, description: "برغر للاختبار فقط", categoryId: "other", category: "أخرى", unitPrice: "2.500", quantity: 10 });
let burgerOptions: any;

await test("PO-03 the seller defines options; only the owner; invalid definitions and prices are refused", async () => {
  assert.equal((await request(`/listings/${burgerId}/options`, "PUT", BURGER, stranger.cookie)).status, 404, "owner only");
  for (const bad of [
    { groups: [{ ...BURGER.groups[0], values: [{ label: "x", deltaMinor: -1 }] }] },
    { groups: [{ ...BURGER.groups[0], values: [{ label: "x", deltaMinor: 0, colorHex: "red" }] }] },
    { groups: [{ ...BURGER.groups[0], values: [{ label: "x", deltaMinor: 0, price: 1 }] }] },
    { groups: Array.from({ length: 9 }, () => BURGER.groups[0]) },
    { groups: BURGER.groups, total: 1 },
  ])
    assert.equal((await request(`/listings/${burgerId}/options`, "PUT", bad, seller.cookie)).status, 400, JSON.stringify(bad).slice(0, 80));
  const set = await request(`/listings/${burgerId}/options`, "PUT", BURGER, seller.cookie);
  assert.equal(set.status, 200, set.raw);
  burgerOptions = set.data.options;
  assert.equal(burgerOptions.groups.length, 3);
  const listing = await request(`/listings/${burgerId}`, "GET", undefined, buyer.cookie);
  assert.equal(listing.data.options.groups[2].values[3].available, false, "the public listing shows the seller's availability");
  assert.equal(listing.data.unitPrice, "2.500", "the listing price stays the base (\"from\")");
});

let cartCard: any;
await test("PO-04 burger card: real options only, the burger stage from them, server totals, incomplete choice cannot be added", async () => {
  const issued = await request("/smart-store/cards", "POST", { listingIds: [burgerId] }, buyer.cookie);
  assert.equal(issued.status, 201, issued.raw);
  let card = SmartStoreCard.parse(issued.data);
  assert.equal(card.vertical, "FOOD");
  assert.equal(card.presentation?.stage, "LAYERED_STACK");
  const stage = card.sections.find((section) => section.kind === "STAGE") as any;
  const realIds = new Set(burgerOptions.groups.flatMap((g: any) => g.values.map((v: any) => v.id)));
  assert.ok(stage.layers.length > 0 && stage.layers.every((layer: any) => realIds.has(layer.optionId)), "every layer is a real value of this listing");
  assert.ok(stage.layers.some((layer: any) => layer.category === "cheese") && stage.layers.some((layer: any) => layer.category === "patty"));
  assert.equal(group(card, "الحجم").kind, "VARIANT_PICKER");
  assert.equal(group(card, "إضافات").options.find((o: any) => o.label === "بصل مكرمل").available, false, "the sold-out add-on is shown as unavailable");
  assert.equal(card.quote!.final, false, "nothing chosen yet: not final");
  assert.match(card.notice ?? "", /اختر/);

  const blocked = await event(buyer.cookie, card, { type: "PRIMARY_ACTION" });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.data.code, "OPTIONS_INCOMPLETE");

  const pick = async (label: string, value: string, selected = true) => {
    const target = group(card, label);
    const option = target.options.find((o: any) => o.label === value);
    const result = await event(buyer.cookie, card, { type: "SELECT_OPTION", groupId: target.groupId, optionId: option.id, selected });
    return result;
  };
  const onion = await pick("إضافات", "بصل مكرمل");
  assert.equal(onion.data.applied, false, "a sold-out add-on cannot be chosen");
  for (const [label, value] of [["الحجم", "كبير"], ["نوع اللحم", "دجاج"], ["إضافات", "جبنة شيدر"], ["إضافات", "صوص خاص"]] as const) {
    const result = await pick(label, value);
    assert.equal(result.status, 200, result.raw);
    card = SmartStoreCard.parse(result.data.card);
  }
  const third = await pick("إضافات", "خس");
  assert.equal(third.data.applied, false, "the add-on maximum (2) holds on the card too");
  assert.equal(card.quote!.final, true);
  assert.equal(card.quote!.total.minor, 2500 + 1250 + 350 + 150, "the server total of the chosen options");
  assert.ok((card.sections.find((s) => s.kind === "STAGE") as any).layers.filter((layer: any) => layer.active).length >= 2, "the stage follows the selection");

  const added = await event(buyer.cookie, card, { type: "PRIMARY_ACTION" });
  assert.equal(added.status, 200, added.raw);
  assert.equal(added.data.addedToCart, 1);
  const replay = await event(buyer.cookie, card, { type: "PRIMARY_ACTION" });
  assert.equal(replay.status, 409, "the same revision again is stale: nothing is added twice");
  cartCard = SmartStoreCard.parse(added.data.card);
  const cart = await request("/cart", "GET", undefined, buyer.cookie);
  const lines = cart.data.filter((line: any) => line.listingId === burgerId);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].quantity, 1, "one add, quantity 1");
  assert.equal(lines[0].unitPrice, "4.250");
  assert.deepEqual(lines[0].chosenOptions.map((o: any) => o.valueLabel).sort(), ["جبنة شيدر", "دجاج", "صوص خاص", "كبير"].sort());
});

await test("PO-05 cart: another choice is another line; the same choice merges; forged prices and foreign ids are refused", async () => {
  const small = [valueId(burgerOptions, "الحجم", "صغير"), valueId(burgerOptions, "نوع اللحم", "لحم بقري")];
  const current = (await request("/cart", "GET", undefined, buyer.cookie)).data;
  const put = await request("/cart", "PUT", { marketId: "JO", items: [...current, { listingId: burgerId, quantity: 2, selection: small, unitPrice: "0.001", fulfilmentType: "PICKUP" }] }, buyer.cookie);
  assert.equal(put.status, 200, put.raw);
  let cart = (await request("/cart", "GET", undefined, buyer.cookie)).data.filter((line: any) => line.listingId === burgerId);
  assert.equal(cart.length, 2, "two choices of one burger are two lines");
  const smallLine = cart.find((line: any) => line.selectionKey === selectionKeyOf(small));
  assert.equal(smallLine.unitPrice, "2.500", "a client price is ignored; the server prices the choice");
  assert.equal(smallLine.quantity, 2);
  // The same choice again (other order of ids) is the same line.
  const again = await request("/cart", "PUT", { marketId: "JO", items: cart.map((line: any) => (line.lineKey === smallLine.lineKey ? { ...line, quantity: 3, selection: [...small].reverse() } : line)) }, buyer.cookie);
  assert.equal(again.status, 200, again.raw);
  cart = (await request("/cart", "GET", undefined, buyer.cookie)).data.filter((line: any) => line.listingId === burgerId);
  assert.equal(cart.length, 2);
  assert.equal(cart.find((line: any) => line.lineKey === smallLine.lineKey).quantity, 3);
  for (const [selection, code] of [
    [[valueId(burgerOptions, "الحجم", "صغير")], "OPTION_MISSING_REQUIRED"],
    [[...small, "v000000000000"], "OPTION_UNKNOWN_VALUE"],
    [[...small, valueId(burgerOptions, "إضافات", "بصل مكرمل")], "OPTION_VALUE_UNAVAILABLE"],
  ] as const) {
    const refused = await request("/cart", "PUT", { marketId: "JO", items: [...cart, { listingId: burgerId, quantity: 1, selection, fulfilmentType: "PICKUP" }] }, buyer.cookie);
    assert.equal(refused.status, 409, refused.raw);
    assert.equal(refused.data.code, code);
  }
  const noChoice = await request("/cart", "PUT", { marketId: "JO", items: [...cart, { listingId: burgerId, quantity: 1 }] }, buyer.cookie);
  assert.equal(noChoice.data.code, "OPTION_MISSING_REQUIRED", "a listing with required options is never added bare");
});

await test("PO-06 checkout: the confirmed total is required and must match; nothing is created otherwise; snapshot, reservation and commission", async () => {
  const lines = (await request("/cart", "GET", undefined, buyer.cookie)).data.filter((line: any) => line.listingId === burgerId);
  const items = lines.map((line: any) => ({ listingId: line.listingId, quantity: line.quantity, fulfilmentType: "PICKUP", selection: line.selection }));
  const total = 4250 * 1 + 2500 * 3;
  const [before] = await db.select().from(offers).where(eq(offers.id, burgerId));
  const ordersBefore = (await db.select({ n: sql<number>`count(*)::int` }).from(orders).where(eq(orders.buyerId, buyer.id)))[0]!.n;
  const missing = await request("/checkout", "POST", { idempotencyKey: `opt-${randomUUID()}`, items }, buyer.cookie);
  assert.equal(missing.status, 409);
  assert.equal(missing.data.code, "CHECKOUT_TOTAL_REQUIRED");
  const wrong = await request("/checkout", "POST", { idempotencyKey: `opt-${randomUUID()}`, items, expectedSubtotalMinor: total - 1, expectedCurrency: "JOD" }, buyer.cookie);
  assert.equal(wrong.status, 409);
  assert.equal(wrong.data.code, "CHECKOUT_TOTAL_CHANGED");
  const [unchanged] = await db.select().from(offers).where(eq(offers.id, burgerId));
  assert.equal(unchanged!.reservedQuantity, before!.reservedQuantity, "no reservation");
  assert.equal((await db.select({ n: sql<number>`count(*)::int` }).from(orders).where(eq(orders.buyerId, buyer.id)))[0]!.n, ordersBefore, "no order");

  const done = await request("/checkout", "POST", { idempotencyKey: `opt-${randomUUID()}`, items, expectedSubtotalMinor: total, expectedCurrency: "JOD" }, buyer.cookie);
  assert.equal(done.status, 201, done.raw);
  const ids = done.data.orders.map((order: any) => order.id);
  assert.equal(ids.length, 2, "two unit prices → two orders (one per price, as before)");
  const rows = await db.select().from(orders).where(inArray(orders.id, ids));
  assert.equal(rows.reduce((sum, row) => sum + row.subtotalMinor, 0), total);
  for (const row of rows) assert.ok(row.platformFeeMinor >= 0 && row.sellerAmountMinor === row.subtotalMinor - row.platformFeeMinor, "commission on the subtotal including options");
  const large = rows.find((row) => row.unitPriceMinor === 4250)!;
  const snapshot = (large.data as any).items[0];
  assert.deepEqual(snapshot.options.map((o: any) => o.valueLabel).sort(), ["جبنة شيدر", "دجاج", "صوص خاص", "كبير"].sort());
  assert.equal(snapshot.baseUnitPriceMinor, 2500);
  assert.equal(snapshot.unitPriceMinor, 4250);
  const [lineRow] = await db.select().from(orderItems).where(eq(orderItems.orderId, large.id));
  assert.equal(lineRow!.unitPriceMinor, 4250);
  assert.deepEqual((lineRow!.data as any).options, snapshot.options);
  const [after] = await db.select().from(offers).where(eq(offers.id, burgerId));
  assert.equal(after!.reservedQuantity, before!.reservedQuantity + 4, "both lines of one listing reserve together");
  const [cart] = await db.select().from(carts).where(and(eq(carts.userId, buyer.id), eq(carts.marketId, "JO")));
  assert.equal((await db.select().from(cartItems).where(and(eq(cartItems.cartId, cart!.id), eq(cartItems.offerId, burgerId)))).length, 0, "purchased lines leave the cart");

  // The snapshot is immutable and independent of later listing edits.
  const edited = await request(`/listings/${burgerId}/options`, "PUT", { groups: [{ ...BURGER.groups[0], id: burgerOptions.groups[0].id, values: burgerOptions.groups[0].values.map((v: any) => ({ id: v.id, label: v.label, deltaMinor: v.deltaMinor + 1000 })) }] }, seller.cookie);
  assert.equal(edited.status, 200, edited.raw);
  const [still] = await db.select().from(orders).where(eq(orders.id, large.id));
  assert.deepEqual((still!.data as any).items, (large.data as any).items);
  await assert.rejects(db.update(orderItems).set({ data: { ...(lineRow!.data as any), options: [] } }).where(eq(orderItems.id, lineRow!.id)), (error: any) => /immutable/i.test(String(error?.cause?.message ?? error?.message)), "the 0056 trigger refuses any change to the snapshot");
  burgerOptions = edited.data.options;
});

await test("PO-07 price or availability changes between cart and checkout: the old total is refused, the new one accepted", async () => {
  const size = burgerOptions.groups[0];
  const medium = size.values.find((v: any) => v.label === "وسط");
  const selection = [medium.id];
  assert.equal((await request("/cart", "PUT", { marketId: "JO", items: [{ listingId: burgerId, quantity: 1, selection }] }, buyer.cookie)).status, 200);
  let [line] = (await request("/cart", "GET", undefined, buyer.cookie)).data;
  assert.equal(line.unitPrice, "4.000", "2.500 + the medium difference 1.500 (after the seller's edit)");
  const shown = 4000;
  // The seller raises the difference after the buyer saw the cart.
  const raised = await request(`/listings/${burgerId}/options`, "PUT", { groups: [{ id: size.id, kind: "SIZE", label: "الحجم", selection: "SINGLE", required: true, values: size.values.map((v: any) => ({ id: v.id, label: v.label, deltaMinor: v.id === medium.id ? 2000 : v.deltaMinor })) }] }, seller.cookie);
  assert.equal(raised.status, 200, raised.raw);
  const items = [{ listingId: burgerId, quantity: 1, fulfilmentType: "PICKUP", selection }];
  const old = await request("/checkout", "POST", { idempotencyKey: `opt-${randomUUID()}`, items, expectedSubtotalMinor: shown, expectedCurrency: "JOD" }, buyer.cookie);
  assert.equal(old.data.code, "CHECKOUT_TOTAL_CHANGED");
  [line] = (await request("/cart", "GET", undefined, buyer.cookie)).data;
  assert.equal(line.unitPrice, "4.500", "the cart shows the current price");
  const again = await request("/checkout", "POST", { idempotencyKey: `opt-${randomUUID()}`, items, expectedSubtotalMinor: shown, expectedCurrency: "JOD" }, buyer.cookie);
  assert.equal(again.data.code, "CHECKOUT_TOTAL_CHANGED", "resending the old total is refused again");

  // The seller removes the chosen value while it sits in the cart: kept as unavailable, checkout refuses it.
  const dropped = await request(`/listings/${burgerId}/options`, "PUT", { groups: [{ id: size.id, kind: "SIZE", label: "الحجم", selection: "SINGLE", required: true, values: size.values.filter((v: any) => v.id !== medium.id).map((v: any) => ({ id: v.id, label: v.label, deltaMinor: v.deltaMinor })) }] }, seller.cookie);
  assert.equal(dropped.status, 200, dropped.raw);
  assert.equal(dropped.data.options.groups[0].values.find((v: any) => v.id === medium.id).available, false);
  [line] = (await request("/cart", "GET", undefined, buyer.cookie)).data;
  assert.equal(line.selectionIssue.code, "VALUE_UNAVAILABLE");
  const refused = await request("/checkout", "POST", { idempotencyKey: `opt-${randomUUID()}`, items, expectedSubtotalMinor: 4500, expectedCurrency: "JOD" }, buyer.cookie);
  assert.equal(refused.status, 409);
  assert.equal(refused.data.code, "OPTION_VALUE_UNAVAILABLE");
  // Accepting the new total after re-choosing works.
  const large = size.values.find((v: any) => v.label === "كبير");
  assert.equal((await request("/cart", "PUT", { marketId: "JO", items: [{ listingId: burgerId, quantity: 1, selection: [large.id] }] }, buyer.cookie)).status, 200);
  [line] = (await request("/cart", "GET", undefined, buyer.cookie)).data;
  const ok = await request("/checkout", "POST", { idempotencyKey: `opt-${randomUUID()}`, items: [{ listingId: burgerId, quantity: 1, fulfilmentType: "PICKUP", selection: [large.id] }], expectedSubtotalMinor: Math.round(Number(line.unitPrice) * 1000), expectedCurrency: "JOD" }, buyer.cookie);
  assert.equal(ok.status, 201, ok.raw);
});

await test("PO-08 fashion and electronics: one garment on its real photo in the seller's colours, an outfit set on the mannequin, studio finishes", async () => {
  const shirtId = await publish(seller, { title: `قميص قطن ${randomUUID().slice(0, 4)}`, description: "قميص للاختبار فقط", categoryId: "fashion", category: "أزياء", unitPrice: "12.000" });
  const shirt = await request(`/listings/${shirtId}/options`, "PUT", {
    groups: [
      { kind: "COLOR", label: "اللون", selection: "SINGLE", required: true, values: [{ label: "كحلي", colorHex: "#1E3A8A", deltaMinor: 0 }, { label: "أبيض", colorHex: "#F8FAFC", deltaMinor: 0 }] },
      { kind: "SIZE", label: "المقاس", selection: "SINGLE", required: true, values: [{ label: "M", deltaMinor: 0 }, { label: "L", deltaMinor: 0 }, { label: "XL", deltaMinor: 1000, available: false }] },
    ],
  }, seller.cookie);
  assert.equal(shirt.status, 200, shirt.raw);
  const card = SmartStoreCard.parse((await request("/smart-store/cards", "POST", { listingIds: [shirtId] }, buyer.cookie)).data);
  // 1A decision kept: one garment is shown on its own photo (studio), never on a drawn figure.
  assert.equal(card.presentation?.stage, "PRODUCT_STUDIO");
  const studio = card.sections.find((s) => s.kind === "STAGE") as any;
  assert.deepEqual(studio.finishes.options.map((o: any) => o.color.toUpperCase()), ["#1E3A8A", "#F8FAFC"], "exactly the seller's colours");
  const sizes = group(card, "المقاس");
  assert.equal(sizes.style, "SIZE");
  assert.equal(sizes.options.find((o: any) => o.label === "XL").available, false);
  const xl = await event(buyer.cookie, card, { type: "SELECT_OPTION", groupId: sizes.groupId, optionId: sizes.options.find((o: any) => o.label === "XL").id, selected: true });
  assert.equal(xl.data.applied, false, "an unavailable size cannot be chosen");

  // An outfit set whose groups name the garments: the mannequin, with only the seller's values.
  const setId = await publish(seller, { title: `طقم رسمي ${randomUUID().slice(0, 4)}`, description: "طقم للاختبار فقط", categoryId: "fashion", category: "أزياء", unitPrice: "45.000" });
  const outfit = await request(`/listings/${setId}/options`, "PUT", {
    groups: [
      { kind: "COLOR", label: "لون الجاكيت", selection: "SINGLE", required: true, values: [{ label: "كحلي", colorHex: "#1E3A8A", deltaMinor: 0 }, { label: "رمادي", colorHex: "#6B7280", deltaMinor: 2000 }] },
      { kind: "COLOR", label: "لون البنطال", selection: "SINGLE", required: true, values: [{ label: "أسود", colorHex: "#111827", deltaMinor: 0 }] },
      { kind: "SIZE", label: "المقاس", selection: "SINGLE", required: true, values: [{ label: "48", deltaMinor: 0 }, { label: "50", deltaMinor: 0 }] },
    ],
  }, seller.cookie);
  assert.equal(outfit.status, 200, outfit.raw);
  let set = SmartStoreCard.parse((await request("/smart-store/cards", "POST", { listingIds: [setId] }, buyer.cookie)).data);
  assert.equal(set.presentation?.stage, "MANNEQUIN");
  const mannequin = set.sections.find((s) => s.kind === "STAGE") as any;
  assert.deepEqual(mannequin.outfit.map((slot: any) => slot.slot).sort(), ["bottom", "outerwear"]);
  assert.deepEqual(mannequin.outfit.find((slot: any) => slot.slot === "outerwear").options.map((o: any) => o.color.toUpperCase()), ["#1E3A8A", "#6B7280"]);
  for (const [label, value] of [["لون الجاكيت", "رمادي"], ["لون البنطال", "أسود"], ["المقاس", "50"]] as const) {
    const target = group(set, label);
    set = SmartStoreCard.parse((await event(buyer.cookie, set, { type: "SELECT_OPTION", groupId: target.groupId, optionId: target.options.find((o: any) => o.label === value).id, selected: true })).data.card);
  }
  assert.equal(set.quote!.total.minor, 47000, "the grey jacket's difference, priced by the server");
  assert.equal((set.sections.find((s) => s.kind === "STAGE") as any).outfit.find((slot: any) => slot.slot === "outerwear").options.find((o: any) => o.label === "رمادي").active, true, "the mannequin follows the choice");

  const phoneId = await publish(seller, { title: `هاتف ذكي ${randomUUID().slice(0, 4)}`, description: "هاتف للاختبار فقط", categoryId: "electronics", category: "إلكترونيات", unitPrice: "300.000" });
  assert.equal((await request(`/listings/${phoneId}/options`, "PUT", {
    groups: [
      { kind: "CAPACITY", label: "السعة", selection: "SINGLE", required: true, values: [{ label: "128GB", deltaMinor: 0 }, { label: "256GB", deltaMinor: 40000 }] },
      { kind: "COLOR", label: "اللون", selection: "SINGLE", required: true, values: [{ label: "أسود", colorHex: "#111827", deltaMinor: 0 }] },
    ],
  }, seller.cookie)).status, 200);
  let phone = SmartStoreCard.parse((await request("/smart-store/cards", "POST", { listingIds: [phoneId] }, buyer.cookie)).data);
  assert.equal(phone.presentation?.stage, "PRODUCT_STUDIO");
  for (const [label, value] of [["السعة", "256GB"], ["اللون", "أسود"]] as const) {
    const target = group(phone, label);
    phone = SmartStoreCard.parse((await event(buyer.cookie, phone, { type: "SELECT_OPTION", groupId: target.groupId, optionId: target.options.find((o: any) => o.label === value).id, selected: true })).data.card);
  }
  assert.equal(phone.quote!.total.minor, 340000);
  assert.equal(phone.quote!.final, true);
});

await test("PO-09 a listing without options behaves exactly as before (card, cart, checkout without a confirmed total)", async () => {
  const plainId = await publish(seller, { title: `ساعة جدار ${randomUUID().slice(0, 4)}`, description: "ساعة للاختبار فقط", categoryId: "other", category: "أخرى", unitPrice: "7.000" });
  const card = SmartStoreCard.parse((await request("/smart-store/cards", "POST", { listingIds: [plainId] }, buyer.cookie)).data);
  assert.equal(card.sections.some((s) => s.kind === "CUSTOMIZER" || (s.kind === "VARIANT_PICKER" && s.style !== "STEPPER")), false);
  assert.equal(card.presentation?.stage, "GALLERY");
  assert.equal(card.quote!.final, true);
  const added = await event(buyer.cookie, card, { type: "PRIMARY_ACTION" });
  assert.equal(added.status, 200, added.raw);
  const line = (await request("/cart", "GET", undefined, buyer.cookie)).data.find((item: any) => item.listingId === plainId);
  assert.equal(line.lineKey, plainId);
  assert.deepEqual(line.selection, []);
  assert.equal(line.chosenOptions, undefined);
  const order = await request("/checkout", "POST", { idempotencyKey: `opt-${randomUUID()}`, items: [{ listingId: plainId, quantity: 1, fulfilmentType: "PICKUP" }] }, buyer.cookie);
  assert.equal(order.status, 201, order.raw);
  assert.equal(order.data.orders[0].items[0].options, undefined, "no options snapshot for a plain listing");
});

await test("PO-10 switch off: options are ignored and cannot be defined", async () => {
  const previous = process.env.DINAR_PRODUCT_OPTIONS;
  process.env.DINAR_PRODUCT_OPTIONS = "false";
  try {
    const refused = await request(`/listings/${burgerId}/options`, "PUT", BURGER, seller.cookie);
    assert.equal(refused.status, 409);
    assert.equal(refused.data.code, "OPTIONS_DISABLED");
    const card = SmartStoreCard.parse((await request("/smart-store/cards", "POST", { listingIds: [burgerId] }, buyer.cookie)).data);
    assert.equal(card.sections.some((s) => s.kind === "CUSTOMIZER"), false, "no options shown while switched off");
    const put = await request("/cart", "PUT", { marketId: "JO", items: [{ listingId: burgerId, quantity: 1, selection: [burgerOptions.groups[0].values[0].id] }] }, buyer.cookie);
    assert.equal(put.status, 409);
    assert.equal(put.data.code, "OPTION_OPTIONS_DISABLED");
  } finally {
    if (previous === undefined) delete process.env.DINAR_PRODUCT_OPTIONS;
    else process.env.DINAR_PRODUCT_OPTIONS = previous;
  }
});

await test("teardown", async () => {
  server.close();
  await pool.end();
});
