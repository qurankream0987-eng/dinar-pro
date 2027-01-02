/**
 * «جاسم ادفع» (DINAR_JASSIM_PAY, off by default): one card an account chose to save, for its own purchases
 * from Jassim. The provider keeps the card; we keep its reference, brand and last four digits.
 *
 * A payment needs the person's own yes to a price on the screen, every time: the request names the checkout
 * and the price that was shown, and the server charges only if both match its own record. No model and no
 * tool reaches this. As everywhere, only the provider's signed event marks a purchase as paid.
 *
 * DINAR_PAY_FORM (off by default): the card is typed in the provider's own secure fields inside our card
 * instead of their ready checkout, which asks a returning buyer for a code sent by email. Jassim sees a
 * single-use token, never a card number. A typed card passes the same checks and the same one row.
 */
import { randomUUID } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { accountCardCharges, accountSavedCards, db } from "@workspace/db";
import { activeWhopAdapter } from "./billing/whop";
import { logger } from "./logger";
import { chargedPrice, type ChargePrice } from "./promotion-billing";
import { paymentStatus } from "./payment-status";
import { assertPayerBelongs } from "./test-payments";

type Env = Record<string, string | undefined>;
export const jassimPayEnabled = (env: Env = process.env) => env.DINAR_JASSIM_PAY?.trim().toLowerCase() === "true";
const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code, expose: true });

export const payFormEnabled = (env: Env = process.env) => env.DINAR_PAY_FORM?.trim().toLowerCase() === "true";
/** What the browser needs to show the provider's secure fields: public identifiers only. */
export function cardFields(price?: ChargePrice) {
  const active = payFormEnabled() ? activeWhopAdapter() : undefined;
  if (!active) return undefined;
  const charged = price && chargedPrice(active.providerKey, price);
  return { ...active.config, ...(charged ? { currency: charged.currencyCode.toLowerCase(), amountMinor: charged.minor } : { currency: "usd" }) };
}
/** A charge's row for a card typed in the form: there is no saved card to name. */
const TYPED = "form";

function adapter(enabled = jassimPayEnabled()) {
  if (!enabled) throw fail(404, "الدفع بالبطاقة المحفوظة غير متاح الآن.", "JASSIM_PAY_DISABLED");
  const active = activeWhopAdapter();
  if (!active) throw fail(503, "الدفع غير موصول الآن؛ لم يُخصم شيء.", "BILLING_PROVIDER_NOT_CONNECTED");
  return active;
}

async function cardOf(userId: string, providerKey = activeWhopAdapter()?.providerKey ?? "") {
  const [row] = await db.select().from(accountSavedCards).where(and(eq(accountSavedCards.userId, userId), eq(accountSavedCards.providerKey, providerKey)));
  return row?.paymentMethodId && row.memberId ? { ...row, paymentMethodId: row.paymentMethodId, memberId: row.memberId } : undefined;
}
const BRANDS: Record<string, string> = { visa: "Visa", mastercard: "Mastercard", amex: "Amex" };
const labelOf = (card: { brand: string | null; last4: string | null }) => `بطاقة${BRANDS[card.brand ?? ""] ? ` ${BRANDS[card.brand ?? ""]}` : ""}${card.last4 ? ` تنتهي بـ ${card.last4}` : ""}`;

/** What cards on the screen need: the saved card's label, or that one can be saved. Undefined while the switch is off. */
export async function savedCardView(userId: string): Promise<{ label?: string } | undefined> {
  if (!jassimPayEnabled() || !activeWhopAdapter()) return undefined;
  const card = await cardOf(userId);
  return card ? { label: labelOf(card) } : {};
}

/** Opens the provider's form that saves a card without charging it. A saved card stays in use until a new one is confirmed deleted first. */
export async function startCardSetup(userId: string, typed = false) {
  const provider = adapter();
  const fields = typed ? cardFields() : undefined;
  if (await cardOf(userId)) throw fail(409, "لديك بطاقة محفوظة. احذفها أولًا لتحفظ غيرها.", "CARD_ALREADY_SAVED");
  const opened = fields ? { checkoutId: TYPED, checkoutUrl: undefined } : await provider.openCardSetup(userId, randomUUID());
  const fresh = { providerKey: provider.providerKey, setupCheckoutId: opened.checkoutId, createdAt: new Date() };
  await db.insert(accountSavedCards).values({ userId, ...fresh }).onConflictDoUpdate({ target: accountSavedCards.userId, set: fresh, setWhere: isNull(accountSavedCards.paymentMethodId) });
  return fields ? { form: fields } : { checkoutUrl: opened.checkoutUrl };
}

/** The card typed in the form is sent to be saved; `confirmCardSetup` then says when it is. */
export async function saveTypedCard(userId: string, token: string, email: string) {
  const provider = adapter(jassimPayEnabled() && payFormEnabled());
  const [row] = await db.select().from(accountSavedCards).where(eq(accountSavedCards.userId, userId));
  if (!row || row.paymentMethodId || (row.setupCheckoutId !== TYPED && !row.setupCheckoutId.startsWith("sint_"))) throw fail(404, "لا توجد بطاقة قيد الحفظ.", "CARD_SETUP_NOT_FOUND");
  const { setupId, clientSecret } = await provider.saveTypedCard({ userId, token, email });
  await db.update(accountSavedCards).set({ setupCheckoutId: setupId }).where(and(eq(accountSavedCards.userId, userId), isNull(accountSavedCards.paymentMethodId)));
  return { pending: true, ...(clientSecret ? { clientSecret } : {}) };
}

/** After the form says it is done: the provider's own list says which card this setup saved. Undefined while it is not there yet. */
export async function confirmCardSetup(userId: string) {
  const provider = adapter();
  const [row] = await db.select().from(accountSavedCards).where(eq(accountSavedCards.userId, userId));
  if (!row) throw fail(404, "لا توجد بطاقة قيد الحفظ.", "CARD_SETUP_NOT_FOUND");
  if (row.paymentMethodId) return { label: labelOf(row) };
  if (row.setupCheckoutId === TYPED) return undefined;
  const saved = await provider.savedBySetup(row.setupCheckoutId, row.createdAt);
  if (!saved) return undefined;
  if (saved.type !== "card") throw fail(422, "تُحفظ البطاقات فقط لهذه الخدمة.", "CARD_ONLY");
  const card = { memberId: saved.memberId, paymentMethodId: saved.paymentMethodId, brand: saved.brand?.slice(0, 30) ?? null, last4: /^\d{4}$/.test(saved.last4 ?? "") ? saved.last4! : null, savedAt: new Date() };
  await db.update(accountSavedCards).set(card).where(and(eq(accountSavedCards.userId, userId), eq(accountSavedCards.setupCheckoutId, row.setupCheckoutId)));
  return { label: labelOf(card) };
}

/** Jassim forgets the card at once; the provider is then asked to delete it too, and the answer says whether it did. */
export async function forgetCard(userId: string) {
  const [gone] = await db.delete(accountSavedCards).where(eq(accountSavedCards.userId, userId)).returning();
  if (!gone?.paymentMethodId || !gone.memberId) return { deletedAtProvider: true };
  const deletedAtProvider = (await activeWhopAdapter(gone.providerKey)?.deleteCard(gone.paymentMethodId, gone.memberId).catch(() => false)) ?? false;
  if (!deletedAtProvider) logger.warn({ event: "saved_card_left_at_provider" }, "The provider did not delete a forgotten card");
  return { deletedAtProvider };
}

/** `clientSecret` opens one payment, for the bank step the buyer may still owe. */
export type ChargeResult = { state: "PAID" | "PROCESSING" | "DECLINED" | "ACTION"; clientSecret?: string };
const KEY_LIVES_MS = 20 * 60 * 60_000;
const RETRY_AFTER_MS = 60_000;

/** Charges the saved card, or the card just typed in the form, for one checkout that is already open, at the price the person just agreed to. */
export async function chargeSavedCard(input: { userId: string; checkoutId: string; priceMinor: number; currencyCode: string; typed?: { token: string; email: string } }): Promise<ChargeResult> {
  const { typed } = input;
  const provider = adapter(typed ? payFormEnabled() : jassimPayEnabled());
  const { userId, checkoutId } = input;
  const record = await paymentStatus(userId, checkoutId);
  if (!record) throw fail(404, "عملية الدفع غير موجودة", "PAYMENT_NOT_FOUND");
  if (record.state === "PAID") return { state: "PAID" };
  if (record.state !== "PENDING") throw fail(409, "انتهت هذه العملية. اطلبها من جديد.", "PAYMENT_ENDED");
  const price = record.price;
  if (!price) throw fail(409, "الاشتراك يُدفع من نموذج الدفع.", "CARD_NOT_FOR_THIS");
  if (price.minor !== input.priceMinor || price.currencyCode !== input.currencyCode) throw fail(409, "تغيّر السعر. راجعه ثم وافق من جديد؛ لم يُخصم شيء.", "PRICE_CHANGED");
  const card = typed ? undefined : await cardOf(userId);
  if (!card && !typed) throw fail(409, "لا توجد بطاقة محفوظة.", "NO_SAVED_CARD");
  const method = card?.paymentMethodId ?? TYPED;

  let [earlier] = await db.select().from(accountCardCharges).where(eq(accountCardCharges.checkoutId, checkoutId));
  if (earlier?.state === "SENT" && earlier.paymentId && earlier.paymentMethodId === TYPED) {
    // One typed before: a bank step is finished, not paid again; only a refused payment makes room for a new one.
    const step = await provider.paymentStep(earlier.paymentId);
    if (step.state !== "DECLINED") return step.state === "ACTION" && typed ? step : { state: "PROCESSING" };
    [earlier] = await declined(checkoutId).returning();
  }
  if (earlier) {
    if (earlier.state === "SENT" && earlier.paymentId) return outcome(await provider.chargeState(earlier.paymentId), checkoutId);
    if (earlier.state === "DECLINED" && !typed && earlier.paymentMethodId === method) return { state: "DECLINED" };
    // Sent without an answer: the same key asks again for the same payment, never for a second one.
    if (earlier.state === "SENT" && Date.now() - earlier.updatedAt.getTime() < RETRY_AFTER_MS) return { state: "PROCESSING" };
    if (earlier.state === "SENT" && (Date.now() - earlier.createdAt.getTime() > KEY_LIVES_MS || typed || earlier.paymentMethodId !== method))
      throw fail(409, "لم نتأكد من محاولة دفع سابقة لهذه العملية. راسل الدعم قبل أن تدفع مرة أخرى.", "CHARGE_UNCLEAR");
  }
  await assertPayerBelongs(userId, provider.providerKey);
  const checkout = await provider.checkoutForCharge(checkoutId);
  const charged = chargedPrice(provider.providerKey, price);
  if (checkout.userId !== userId || checkout.currencyCode !== charged.currencyCode || Math.round(checkout.price * 10 ** charged.scale) !== charged.minor)
    throw fail(409, "لا يطابق هذا الدفع سعره المعتمد؛ لم يُخصم شيء.", "PRICE_CHANGED");

  // Written first: of two taps one wins this row, and only the winner asks the provider.
  const now = new Date();
  const row = { providerKey: provider.providerKey, paymentMethodId: method, metadata: checkout.metadata, state: "SENT", updatedAt: now };
  const [mine] = earlier
    ? await db.update(accountCardCharges)
        .set({ ...row, ...(earlier.state === "DECLINED" ? { attempt: earlier.attempt + 1, paymentId: null, createdAt: now } : {}) })
        .where(and(eq(accountCardCharges.checkoutId, checkoutId), eq(accountCardCharges.attempt, earlier.attempt), eq(accountCardCharges.state, earlier.state), eq(accountCardCharges.updatedAt, earlier.updatedAt))).returning()
    : await db.insert(accountCardCharges).values({ checkoutId, userId, ...row, createdAt: now }).onConflictDoNothing().returning();
  if (!mine) return { state: "PROCESSING" };

  const sent = await provider.chargeCard({ key: `jassim-pay-${checkoutId}-${mine.attempt}`, variantId: checkout.variantId, with: card ? { memberId: card.memberId, paymentMethodId: card.paymentMethodId } : { ...typed!, checkoutId }, metadata: checkout.metadata });
  if (sent === "REFUSED") {
    await declined(checkoutId);
    return { state: "DECLINED" };
  }
  if (sent === "UNKNOWN") return { state: "PROCESSING" };
  await db.update(accountCardCharges).set({ paymentId: sent.paymentId, updatedAt: new Date() }).where(and(eq(accountCardCharges.checkoutId, checkoutId), eq(accountCardCharges.attempt, mine.attempt)));
  // The browser follows a typed card's payment itself: the bank may ask its owner something.
  if (typed) return { state: "PROCESSING", ...(sent.clientSecret ? { clientSecret: sent.clientSecret } : {}) };
  return outcome(await provider.chargeState(sent.paymentId), checkoutId);
}

const declined = (checkoutId: string) => db.update(accountCardCharges).set({ state: "DECLINED", updatedAt: new Date() }).where(eq(accountCardCharges.checkoutId, checkoutId));
async function outcome(state: "PAID" | "PROCESSING" | "DECLINED", checkoutId: string): Promise<ChargeResult> {
  if (state === "DECLINED") await declined(checkoutId);
  // «PAID» here is not yet our record: the card keeps asking until the signed event is applied.
  return { state: state === "DECLINED" ? "DECLINED" : "PROCESSING" };
}

/** How the saved card's payment of this checkout stands, for a card opened again. One that got no answer within a minute may be asked for again (the same payment). */
export async function cardChargeState(checkoutId: string): Promise<"SENT" | "DECLINED" | undefined> {
  const [row] = await db.select().from(accountCardCharges).where(eq(accountCardCharges.checkoutId, checkoutId));
  if (row?.paymentMethodId === TYPED) return undefined;
  if (row?.state === "SENT" && !row.paymentId && Date.now() - row.updatedAt.getTime() >= RETRY_AFTER_MS) return undefined;
  return row?.state as "SENT" | "DECLINED" | undefined;
}
