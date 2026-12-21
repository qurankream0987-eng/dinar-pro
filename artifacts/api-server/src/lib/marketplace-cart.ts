import { assertCartAvailable } from "./commerce-mode";
import { createHash, randomUUID } from "node:crypto";
import { recordAdInterest } from "./ad-interests";
import { and, desc, eq, sql } from "drizzle-orm";
import { aiResultSets, aiUiBlocks, cartItems, carts, conversations, db, messages, users } from "@workspace/db";
import { isMarketAvailable, marketFor } from "./markets";
import { categoryById } from "./marketplace-categories";
import { inactiveBusinessListingIds, listing, offerRowsByIds } from "./marketplace-listings";
import { acceptedAgreementsByListing } from "./negotiations";
import { directPurchaseAllowed, priceRepresentationOf } from "@workspace/api-zod/listing-pricing";
import { listingOptionsOf, normalizeSelection, priceSelection, selectionKeyOf } from "./product-options";

type ResolvedMarket = Awaited<ReturnType<typeof marketFor>>;
/** One cart line: a listing and (1B) the buyer's chosen option value ids. */
type CartLine = { listingId: string; quantity: number; selection?: string[] };

const fail = (status: number, message: string, code?: string) =>
  Object.assign(new Error(message), { status, ...(code ? { code, expose: true } : {}) });
/** A line's identity: the listing and its selection (same listing, other options = another line). */
export const cartLineKey = (listingId: string, selectionKey: string) => (selectionKey ? `${listingId}:${selectionKey}` : listingId);

/** Same rule as checkout: only a definite asking price (FIXED) is bought without an agreement. */
export const CART_NEEDS_AGREEMENT =
  "سعر هذا الإعلان قابل للتفاوض؛ اتفق مع البائع على السعر قبل إضافته إلى السلة";
const money = (minor: number, scale: number) => (minor / 10 ** scale).toFixed(scale);

async function persistCart(
  tx: any,
  actor: typeof users.$inferSelect,
  market: ResolvedMarket,
  items: CartLine[],
) {
  if (!Array.isArray(items) || items.length > 100)
    throw fail(400, "السلة غير صالحة");

  const rows = await offerRowsByIds(market.id, items.map((item) => item?.listingId), tx);
  const inactive = await inactiveBusinessListingIds(market.id, tx);
  const categoryRows = await Promise.all(
    [...new Set(rows.map(({ offer }) => offer.data.categoryId).filter(Boolean))]
      .map((id) => categoryById(String(id), tx)),
  );
  const categories = new Map(
    categoryRows.filter(Boolean).map((category: any) => [category.id, category]),
  );
  const [stored] = await tx
    .select()
    .from(carts)
    .where(and(eq(carts.userId, actor.id), eq(carts.marketId, market.id)));
  const storedQuantities = new Map<string, number>(
    stored
      ? (await tx.select().from(cartItems).where(eq(cartItems.cartId, stored.id))).map(
          (line: typeof cartItems.$inferSelect) => [cartLineKey(line.offerId, line.selectionKey), line.quantity],
        )
      : [],
  );
  // Selections are normalised once; stock is checked per listing across all of its lines.
  const normalized = items.map((item) => ({ ...item, selection: normalizeSelection(item?.selection) }));
  const perListing = new Map<string, number>();
  for (const item of normalized) perListing.set(item.listingId, (perListing.get(item.listingId) ?? 0) + (Number(item.quantity) || 0));
  const agreements = await acceptedAgreementsByListing(
    actor.id,
    market.id,
    items.map((item) => item.listingId).filter((id) => typeof id === "string"),
    tx,
  );
  const seen = new Set<string>();
  for (const item of normalized) {
    const row = rows.find(({ offer }) => offer.id === item.listingId);
    const selectionKey = selectionKeyOf(item.selection);
    const lineKey = cartLineKey(item.listingId, selectionKey);
    const grows = item.quantity > (storedQuantities.get(lineKey) ?? 0);
    const semantics = row
      ? (categories.get(String(row.offer.data.categoryId)) as any)?.rules?.inventory?.semantics
      : undefined;
    if (row && semantics === "SINGLE" && item.quantity > 1)
      throw fail(409, "هذا العرض مخصص لوحدة واحدة");
    if (
      row &&
      row.offer.inventoryMode !== "UNLIMITED" &&
      (perListing.get(item.listingId) ?? 0) >
        Math.max(
          0,
          (row.offer.availableQuantity ?? 0) - row.offer.reservedQuantity,
        )
    )
      throw fail(409, "الكمية المطلوبة تتجاوز المخزون المتاح");
    if (
      !Number.isSafeInteger(item.quantity) ||
      item.quantity < 1 ||
      item.quantity > 1000000 ||
      seen.has(lineKey) ||
      !row ||
      inactive.has(item.listingId) ||
      row.offer.status !== "PUBLISHED" ||
      priceRepresentationOf(row.offer) === null ||
      row.seller.status !== "ACTIVE"
    )
      throw fail(409, "عنصر غير صالح أو من سوق آخر");
    const agreement = agreements.get(item.listingId);
    // 1B: a new or growing line must carry a valid, available selection priced by the server now.
    // A line already in the cart may stay or shrink when its choice lapses (checkout refuses it).
    const options = listingOptionsOf(row.offer.data);
    if (grows && (options || item.selection.length)) {
      if (agreement && item.selection.length)
        throw fail(409, "السعر المتفق عليه يخص المنتج الأساسي؛ لا يُجمع مع خيارات مسعّرة في السلة", "OPTIONS_WITH_AGREEMENT");
      if (!agreement) {
        const priced = priceSelection(options, row.offer.unitPriceMinor ?? 0, item.selection);
        if (!priced.ok) throw fail(409, priced.message, `OPTION_${priced.code}`);
      }
    }
    // An agreement prices any listing for this buyer (and caps its quantity); without one only a
    // definite asking price is purchasable.
    if (agreement || !directPurchaseAllowed(priceRepresentationOf(row.offer), row.offer.unitPriceMinor)) {
      // A line already in the cart may stay or shrink after its agreement lapses (checkout
      // refuses it with the reason); it can never be added or grow without an agreement.
      if (!agreement && grows)
        throw fail(409, CART_NEEDS_AGREEMENT);
      if (agreement && item.quantity > agreement.quantity)
        throw fail(409, `السعر المتفق عليه يشمل ${agreement.quantity} فقط؛ عدّل الكمية`);
    }
    seen.add(lineKey);
  }

  await tx
    .insert(carts)
    .values({ id: randomUUID(), userId: actor.id, marketId: market.id })
    .onConflictDoNothing();
  const [cart] = await tx
    .select()
    .from(carts)
    .where(and(eq(carts.userId, actor.id), eq(carts.marketId, market.id)));
  if (!cart) throw fail(500, "تعذر حفظ السلة");

  await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
  if (normalized.length) {
    await tx.insert(cartItems).values(
      normalized.map((item) => ({
        id: randomUUID(),
        cartId: cart.id,
        offerId: item.listingId,
        quantity: item.quantity,
        selection: item.selection,
        selectionKey: selectionKeyOf(item.selection),
      })),
    );
  }
}

export async function getMarketplaceCart(
  userId: string,
  market: ResolvedMarket,
  tx: any = db,
) {
  const [cart] = await tx
    .select()
    .from(carts)
    .where(and(eq(carts.userId, userId), eq(carts.marketId, market.id)));
  if (!cart) return [];

  const items: Array<typeof cartItems.$inferSelect> = await tx.select().from(cartItems).where(eq(cartItems.cartId, cart.id));
  const rows = await offerRowsByIds(market.id, items.map((item) => item.offerId), tx);
  const agreements = await acceptedAgreementsByListing(
    userId,
    market.id,
    items.map((item: typeof cartItems.$inferSelect) => item.offerId),
    tx,
  );
  return items.flatMap((item: typeof cartItems.$inferSelect) => {
    const row = rows.find(({ offer }: any) => offer.id === item.offerId);
    const agreement = agreements.get(item.offerId);
    // A line without any price (no agreement, no public amount) cannot be shown as a cart line.
    if (!row || priceRepresentationOf(row.offer) === null || (row.offer.unitPriceMinor === null && !agreement))
      return [];
    const current = listing(row.offer, row.seller, market);
    const available =
      current.inventoryMode === "UNLIMITED"
        ? null
        : Math.max(0, current.availableQuantity! - current.reservedQuantity);
    const line = { lineKey: cartLineKey(item.offerId, item.selectionKey), selectionKey: item.selectionKey, selection: item.selection ?? [] };
    if (!agreement && directPurchaseAllowed(priceRepresentationOf(row.offer), row.offer.unitPriceMinor)) {
      // 1B: the line is priced from the listing's current options by the one server function; a
      // lapsed choice stays visible with the reason and cannot be checked out until changed.
      const options = listingOptionsOf(row.offer.data);
      if (!options && !line.selection.length)
        return [{ ...current, ...line, listingId: current.id, quantity: item.quantity, availableQuantity: available }];
      const priced = priceSelection(options, row.offer.unitPriceMinor!, line.selection);
      return [
        priced.ok
          ? { ...current, ...line, listingId: current.id, quantity: item.quantity, availableQuantity: available, unitPrice: money(priced.unitMinor, market.minorUnitScale), baseUnitPrice: current.unitPrice, chosenOptions: priced.options.map((option) => ({ ...option, delta: money(option.deltaMinor, market.minorUnitScale) })) }
          : { ...current, ...line, listingId: current.id, quantity: item.quantity, availableQuantity: available, chosenOptions: [], selectionIssue: { code: priced.code, message: priced.message } },
      ];
    }
    // The cart shows exactly what checkout will charge: this buyer's agreed price, capped at the
    // agreed quantity, or a line that must be agreed first (never the public price as if buyable).
    return [
      agreement
        ? {
            ...current,
            ...line,
            ...(line.selection.length ? { selectionIssue: { code: "OPTIONS_WITH_AGREEMENT", message: "السعر المتفق عليه يخص المنتج الأساسي؛ احذف الخيارات أو هذا البند" } } : {}),
            listingId: current.id,
            quantity: item.quantity,
            unitPrice: money(agreement.agreedAmountMinor!, market.minorUnitScale),
            ...(current.unitPrice !== null ? { listedUnitPrice: current.unitPrice } : {}),
            agreedPrice: true,
            availableQuantity:
              available === null ? agreement.quantity : Math.min(available, agreement.quantity),
          }
        : {
            ...current,
            ...line,
            listingId: current.id,
            quantity: item.quantity,
            requiresAgreement: true,
            availableQuantity: available,
          },
    ];
  });
}

export async function replaceMarketplaceCart(
  userId: string,
  requestedMarketId: string,
  items: CartLine[],
) {
  assertCartAvailable(); // contact-first release: dormant unless the commerce v2 cart is on
  await db.transaction(async (tx) => {
    const [actor] = await tx
      .select()
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!actor) throw fail(401, "سجّل الدخول للمتابعة");
    const market = await marketFor({ actor }, tx);
    if (requestedMarketId !== market.id)
      throw fail(409, "تغير السوق، أعد تحميل السلة");
    await persistCart(tx, actor, market, items);
  });
  return { ok: true };
}

async function validatedCartListing(
  tx: any,
  actor: typeof users.$inferSelect,
  market: ResolvedMarket,
  listingId: string,
) {
  const rows = await offerRowsByIds(market.id, [listingId], tx);
  const row = rows.find(({ offer }: any) => offer.id === listingId);
  if (
    !row ||
    (await inactiveBusinessListingIds(market.id, tx)).has(listingId) ||
    row.offer.status !== "PUBLISHED" ||
    !["FIXED", "NEGOTIABLE"].includes(row.offer.pricingMode) ||
    row.offer.unitPriceMinor === null ||
    row.seller.status !== "ACTIVE" ||
    market.restrictedCategories.includes(row.offer.data.category)
  )
    throw fail(409, "هذا العرض لم يعد متاحًا في سوقك الحالي");
  if (row.offer.sellerId === actor.id)
    throw fail(409, "لا يمكنك شراء عرضك الخاص");
  return row;
}

async function cartItemsAfterAdd(
  tx: any,
  actor: typeof users.$inferSelect,
  market: ResolvedMarket,
  row: any,
  listingId: string,
  quantity: number,
  selection: string[] = [],
) {
  const selectionKey = selectionKeyOf(selection);
  const [cart] = await tx
    .select()
    .from(carts)
    .where(and(eq(carts.userId, actor.id), eq(carts.marketId, market.id)));
  const currentItems = cart
    ? await tx
        .select()
        .from(cartItems)
        .where(eq(cartItems.cartId, cart.id))
    : [];
  const existing = currentItems.find((item: any) => item.offerId === listingId && item.selectionKey === selectionKey);
  const nextQuantity = (existing?.quantity ?? 0) + quantity;
  const otherLines = currentItems.filter((item: any) => item.offerId === listingId && item !== existing).reduce((sum: number, item: any) => sum + item.quantity, 0);
  if (
    row.offer.inventoryMode === "LIMITED" &&
    nextQuantity + otherLines >
      Math.max(
        0,
        (row.offer.availableQuantity ?? 0) - row.offer.reservedQuantity,
      )
  )
    throw fail(409, "الكمية المطلوبة تتجاوز المخزون المتاح");

  const items: CartLine[] = currentItems.map((item: any) => ({
    listingId: item.offerId,
    quantity: item === existing ? nextQuantity : item.quantity,
    selection: item.selection ?? [],
  }));
  if (!existing) items.push({ listingId, quantity, selection });
  return { items, nextQuantity };
}

export async function addMarketplaceCartItem(input: {
  userId: string;
  expectedMarketId: string;
  listingId: string;
  quantity: number;
  /** 1B: chosen option value ids (validated and priced by the server). */
  selection?: string[];
}, outer?: any) {
  assertCartAvailable(); // contact-first release: dormant unless the commerce v2 cart is on
  const { userId, expectedMarketId, listingId, quantity } = input;
  const selection = normalizeSelection(input.selection);
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100)
    throw fail(400, "الكمية غير صالحة");

  const run = async (tx: any) => {
    const [actor] = await tx
      .select()
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!actor) throw fail(401, "سجّل الدخول للمتابعة");
    const market = await marketFor({ actor }, tx);
    if (market.id !== expectedMarketId)
      throw fail(409, "تغير السوق، أعد تحميل المحادثة");
    if (!isMarketAvailable(market))
      throw fail(409, "هذا السوق غير متاح حاليًا");

    const row = await validatedCartListing(tx, actor, market, listingId);
    const { items, nextQuantity } = await cartItemsAfterAdd(
      tx,
      actor,
      market,
      row,
      listingId,
      quantity,
      selection,
    );
    await persistCart(tx, actor, market, items);
    const data = row.offer.data as { title?: string; categoryId?: string };
    return {
      listing: listing(row.offer, row.seller, market),
      quantity: nextQuantity,
      interest: { categoryId: data.categoryId ?? null, text: data.title ?? "" },
    };
  };
  // A smart card adds inside its own transaction (card lock + cart write commit together).
  const added = outer ? await run(outer) : await db.transaction(run);
  // Interest-based ads (only if the buyer turned them ON); never affects the cart result.
  // Inside a caller's transaction it is not committed yet, so the caller's commit decides.
  if (!outer) await recordAdInterest({ userId, source: "CART", categoryId: added.interest.categoryId, text: added.interest.text });
  return { listing: added.listing, quantity: added.quantity };
}

/**
 * A card's "add to cart" is one request with one effect. The card's identity — conversation,
 * result set and listing — is the idempotency key, recorded as the assistant receipt in the same
 * transaction as the cart write, under the user's row lock. A repeat, a retry after a timeout, a
 * reload, or the same card from a second session returns the stored receipt and never increments
 * the cart again. The listing, result-set expiry and stock are revalidated inside that lock.
 */
export type CardAddReceipt = {
  id: string;
  body: string;
  createdAt: Date;
  block: { resultSetId: string; listings: unknown[]; surface: "CART" };
};

const CARD_ADD_SCOPE = "CARD_ADD_V1";
export function cardAddReceiptKey(input: { conversationId: string; resultSetId: string; listingId: string }) {
  return createHash("sha256")
    .update(`${CARD_ADD_SCOPE}:${input.conversationId}:${input.resultSetId}:${input.listingId}`)
    .digest("hex");
}

function receiptOf(row: typeof messages.$inferSelect): CardAddReceipt {
  const metadata = row.metadata as Record<string, unknown>;
  return {
    id: row.id,
    body: row.body,
    createdAt: row.createdAt,
    block: { resultSetId: String(metadata.blockResultSetId ?? ""), listings: [], surface: "CART" },
  };
}

export async function findCardAddReceipt(input: {
  conversationId: string;
  resultSetId: string;
  listingId: string;
}): Promise<CardAddReceipt | null> {
  const key = cardAddReceiptKey(input);
  const [row] = await db
    .select()
    .from(messages)
    .where(and(eq(messages.conversationId, input.conversationId), sql`${messages.metadata}->>'cardAddKey' = ${key}`))
    .orderBy(desc(messages.createdAt))
    .limit(1);
  return row ? receiptOf(row) : null;
}

export async function addMarketplaceCartItemOnce(input: {
  userId: string;
  expectedMarketId: string;
  conversationId: string;
  resultSetId: string;
  listingId: string;
  quantity: number;
}) {
  assertCartAvailable(); // contact-first release: dormant unless the commerce v2 cart is on
  const { userId, expectedMarketId, conversationId, resultSetId, listingId, quantity } = input;
  if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 100)
    throw fail(400, "الكمية غير صالحة");
  const key = cardAddReceiptKey({ conversationId, resultSetId, listingId });

  let interest: { categoryId: string | null; text: string } | undefined;
  const outcome = await db.transaction(async (tx) => {
    const [actor] = await tx
      .select()
      .from(users)
      .where(eq(users.id, userId))
      .for("update");
    if (!actor) throw fail(401, "سجّل الدخول للمتابعة");
    const market = await marketFor({ actor }, tx);
    if (market.id !== expectedMarketId)
      throw fail(409, "تغير السوق، أعد تحميل المحادثة");
    if (!isMarketAvailable(market))
      throw fail(409, "هذا السوق غير متاح حاليًا");

    const [prior] = await tx
      .select()
      .from(messages)
      .where(and(eq(messages.conversationId, conversationId), sql`${messages.metadata}->>'cardAddKey' = ${key}`))
      .orderBy(desc(messages.createdAt))
      .limit(1);
    if (prior) return { receipt: receiptOf(prior), replayed: true };

    const [resultSet] = await tx
      .select()
      .from(aiResultSets)
      .where(
        and(
          eq(aiResultSets.id, resultSetId),
          eq(aiResultSets.conversationId, conversationId),
          eq(aiResultSets.marketId, market.id),
        ),
      )
      .for("update");
    if (
      !resultSet ||
      (resultSet.expiresAt && resultSet.expiresAt.getTime() <= Date.now()) ||
      !resultSet.resourceIds.includes(listingId)
    )
      throw fail(409, "لم يعد هذا العرض ضمن نتائج هذه المحادثة؛ أعد البحث ثم حاول مجددًا");

    const row = await validatedCartListing(tx, actor, market, listingId);
    const interestData = row.offer.data as { title?: string; categoryId?: string };
    interest = { categoryId: interestData.categoryId ?? null, text: interestData.title ?? "" };
    const { items, nextQuantity } = await cartItemsAfterAdd(
      tx,
      actor,
      market,
      row,
      listingId,
      quantity,
    );
    await persistCart(tx, actor, market, items);

    const title = listing(row.offer, row.seller, market).title;
    const body = `أُضيف «${title}» إلى سلتك (${nextQuantity}). راجع السلة قبل إكمال الطلب.`;
    const blockResultSetId = randomUUID();
    const [message] = await tx
      .insert(messages)
      .values({
        id: randomUUID(),
        conversationId,
        actor: "ASSISTANT",
        body,
        contentType: "TEXT",
        metadata: {
          cardAddKey: key,
          cardAdd: "ADD_TO_CART",
          resultSetId,
          listingId,
          quantity: nextQuantity,
          blockResultSetId,
        },
      })
      .returning();
    await tx.insert(aiUiBlocks).values({
      id: randomUUID(),
      conversationId,
      messageId: message!.id,
      blockType: "SURFACE",
      version: 1,
      payload: { resultSetId: blockResultSetId, listings: [], surface: "CART" },
      ordinal: 0,
    });
    await tx.update(conversations).set({ updatedAt: new Date() }).where(eq(conversations.id, conversationId));
    return { receipt: receiptOf(message!), replayed: false };
  });
  // Assigned inside the transaction callback; read through a cast so TypeScript keeps the type.
  const captured = interest as { categoryId: string | null; text: string } | undefined;
  if (captured && !outcome.replayed) await recordAdInterest({ userId, source: "CART", categoryId: captured.categoryId, text: captured.text });
  return outcome;
}

/**
 * Add all explicitly selected result-set items in one cart transaction. A failed
 * line rejects the whole operation; callers must not loop over single-item writes.
 */
export async function addMarketplaceCartItems(input: {
  userId: string;
  expectedMarketId: string;
  items: CartLine[];
}) {
  assertCartAvailable(); // contact-first release: dormant unless the commerce v2 cart is on
  if (
    !Array.isArray(input.items) ||
    input.items.length < 1 ||
    input.items.length > 24 ||
    input.items.some(
      (item) =>
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1 ||
        item.quantity > 100,
    ) ||
    new Set(input.items.map((item) => item.listingId)).size !== input.items.length
  )
    throw fail(400, "العناصر المحددة غير صالحة");

  return db.transaction(async (tx) => {
    const [actor] = await tx
      .select()
      .from(users)
      .where(eq(users.id, input.userId))
      .for("update");
    if (!actor) throw fail(401, "سجّل الدخول للمتابعة");
    const market = await marketFor({ actor }, tx);
    if (market.id !== input.expectedMarketId)
      throw fail(409, "تغير السوق، أعد تحميل المحادثة");
    if (!isMarketAvailable(market))
      throw fail(409, "هذا السوق غير متاح حاليًا");

    const [cart] = await tx
      .select()
      .from(carts)
      .where(and(eq(carts.userId, actor.id), eq(carts.marketId, market.id)));
    const existing = cart
      ? await tx.select().from(cartItems).where(eq(cartItems.cartId, cart.id))
      : [];
    // Lines are keyed by listing and selection: result-set adds carry no options, so a line with
    // chosen options already in the cart stays its own line.
    const quantities = new Map<string, CartLine>(
      existing.map((item: typeof cartItems.$inferSelect) => [
        cartLineKey(item.offerId, item.selectionKey),
        { listingId: item.offerId, quantity: item.quantity, selection: item.selection ?? [] },
      ]),
    );
    for (const item of input.items) {
      const prior = quantities.get(item.listingId);
      quantities.set(item.listingId, { listingId: item.listingId, quantity: (prior?.quantity ?? 0) + item.quantity, selection: [] });
    }
    const next = [...quantities.values()];
    const rows = await offerRowsByIds(market.id, input.items.map((item) => item?.listingId), tx);
    const inactive = await inactiveBusinessListingIds(market.id, tx);
    for (const item of input.items) {
      const row = rows.find(({ offer }) => offer.id === item.listingId);
      if (
        !row ||
        inactive.has(item.listingId) ||
        row.offer.status !== "PUBLISHED" ||
        !["FIXED", "NEGOTIABLE"].includes(row.offer.pricingMode) ||
        row.offer.unitPriceMinor === null ||
        row.seller.status !== "ACTIVE" ||
        row.offer.sellerId === actor.id ||
        market.restrictedCategories.includes(row.offer.data.category)
      )
        throw fail(409, "أحد العروض المحددة لم يعد متاحًا");
    }
    await persistCart(tx, actor, market, next);
    return { items: await getMarketplaceCart(actor.id, market, tx) };
  });
}

/** Update or remove one existing cart line under the cart owner's transaction lock. */
export async function updateMarketplaceCartLine(input: {
  userId: string;
  expectedMarketId: string;
  listingId: string;
  quantity: number | null;
  /** 1B: which line of this listing ('' = the line without options). */
  selectionKey?: string;
}) {
  assertCartAvailable(); // contact-first release: dormant unless the commerce v2 cart is on
  const selectionKey = input.selectionKey ?? "";
  if (
    input.quantity !== null &&
    (!Number.isSafeInteger(input.quantity) ||
      input.quantity < 1 ||
      input.quantity > 100)
  )
    throw fail(400, "الكمية غير صالحة");

  return db.transaction(async (tx) => {
    const [actor] = await tx
      .select()
      .from(users)
      .where(eq(users.id, input.userId))
      .for("update");
    if (!actor) throw fail(401, "سجّل الدخول للمتابعة");
    const market = await marketFor({ actor }, tx);
    if (market.id !== input.expectedMarketId)
      throw fail(409, "تغير السوق، أعد تحميل السلة");
    const [cart] = await tx
      .select()
      .from(carts)
      .where(and(eq(carts.userId, actor.id), eq(carts.marketId, market.id)));
    const current = cart
      ? await tx.select().from(cartItems).where(eq(cartItems.cartId, cart.id))
      : [];
    const target = (item: typeof cartItems.$inferSelect) => item.offerId === input.listingId && item.selectionKey === selectionKey;
    if (!current.some(target))
      throw fail(409, "تغيرت السلة؛ راجع العناصر الحالية");
    const next: CartLine[] = current.flatMap((item: typeof cartItems.$inferSelect) => {
      if (!target(item)) {
        return [{ listingId: item.offerId, quantity: item.quantity, selection: item.selection ?? [] }];
      }
      return input.quantity === null
        ? []
        : [{ listingId: item.offerId, quantity: input.quantity, selection: item.selection ?? [] }];
    });
    await persistCart(tx, actor, market, next);
    return { items: await getMarketplaceCart(actor.id, market, tx) };
  });
}