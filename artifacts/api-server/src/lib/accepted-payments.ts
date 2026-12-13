/**
 * JassimAI 1.0 payment policy (owner decision, final): Jassim is a discovery and contact platform,
 * not a financial intermediary. The seller DECLARES which payment methods they accept; Jassim only
 * DISPLAYS that declaration. Buyer and seller agree and pay outside Jassim. Nothing here collects,
 * holds, transfers, settles or confirms money.
 *
 * `acceptedPayments` lives in the listing's data JSON (no schema change). It is provider-neutral so
 * a seller in any market can name what is available there. It is written only from the seller's
 * own words or the seller's own form edit (never inferred, never defaulted). When it is absent the
 * buyer sees NO_PAYMENT_DECLARED_TEXT, never an invented method.
 *
 * The older `paymentMethods` ([CASH_DIRECT, CARD]) belongs to the dormant checkout module
 * (BDINAR_COMMERCE_MODE=CHECKOUT) and is not shown to buyers in the contact-first release.
 */
import { normalizeSearch } from "../ai/search-context";

export const ACCEPTED_PAYMENT_METHODS = ["CASH", "CLIQ", "BANK_TRANSFER", "MOBILE_WALLET", "OTHER"] as const;
export type AcceptedPaymentMethod = (typeof ACCEPTED_PAYMENT_METHODS)[number];
export type AcceptedPayments = { methods: AcceptedPaymentMethod[]; otherLabel?: string; note?: string };

export const ACCEPTED_PAYMENT_LABEL: Record<AcceptedPaymentMethod, string> = {
  CASH: "نقدًا عند اللقاء",
  CLIQ: "كليك (CliQ)",
  BANK_TRANSFER: "تحويل بنكي",
  MOBILE_WALLET: "محفظة إلكترونية",
  OTHER: "طريقة أخرى",
};

/** What a buyer sees when the seller declared no method (owner wording). */
export const NO_PAYMENT_DECLARED_TEXT = "لم يحدد البائع طريقة الدفع — اتفق معه مباشرة";
/** Always shown next to the methods: the payment happens between the two parties, not in Jassim. */
export const OUTSIDE_JASSIM_TEXT = "الدفع يتم مباشرة بينك وبين البائع خارج جاسم؛ جاسم لا يستلم أي مبلغ ولا يضمن الصفقة.";

const NOTE_MAX = 140;
const OTHER_LABEL_MAX = 40;
// Control and bidi-override characters never reach a buyer's screen from seller text.
const UNSAFE = /[\u0000-\u001f\u007f‪-‮⁦-⁩]/gu;
const clean = (value: unknown, max: number) =>
  typeof value === "string" ? value.replace(UNSAFE, " ").replace(/\s+/gu, " ").trim().slice(0, max) : "";

/** The stored declaration, sanitized; undefined when the seller declared nothing usable. */
export function acceptedPaymentsOf(data: unknown): AcceptedPayments | undefined {
  const raw = (data as { acceptedPayments?: unknown } | null | undefined)?.acceptedPayments;
  return normalizeAcceptedPayments(raw);
}

export function normalizeAcceptedPayments(raw: unknown): AcceptedPayments | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const record = raw as { methods?: unknown; otherLabel?: unknown; note?: unknown };
  const methods = Array.isArray(record.methods)
    ? ACCEPTED_PAYMENT_METHODS.filter((method) => (record.methods as unknown[]).includes(method))
    : [];
  if (!methods.length) return undefined;
  const otherLabel = methods.includes("OTHER") ? clean(record.otherLabel, OTHER_LABEL_MAX) : "";
  const note = clean(record.note, NOTE_MAX);
  return { methods, ...(otherLabel ? { otherLabel } : {}), ...(note ? { note } : {}) };
}

/** Arabic labels in declaration order («نقدًا عند اللقاء، كليك (CliQ)»). */
export function acceptedPaymentsLabel(value: AcceptedPayments | undefined): string {
  if (!value) return NO_PAYMENT_DECLARED_TEXT;
  return value.methods
    .map((method) => (method === "OTHER" && value.otherLabel ? value.otherLabel : ACCEPTED_PAYMENT_LABEL[method]))
    .join("، ");
}

const CLIQ = /(?:^|\s)(?:و|ب|وب|عبر\s+|على\s+)?(?:كليك|كلك|cliq)(?=\s|$)/iu;
const CASH = /(?:^|\s)(?:و|ب|وب|بال|وبال|ال)?(?:كاش|نقد|نقدا|نقدي|cash)(?=\s|$)|(?:الدفع|ادفع|دفع)\s+عند\s+(?:الاستلام|اللقاء|التسليم)/iu;
const BANK = /تحويل(?:\s+(?:بنكي|على البنك|للبنك|عالبنك))?|حواله(?:\s+بنكيه)?|حوالة(?:\s+بنكية)?|bank transfer|iban|ايبان/iu;
const WALLET = /محفظه|محفظة|wallet|زين كاش|اورانج موني|orange money|ومض|wamd|stc ?pay|ويسترن/iu;
const PAYMENT_CONTEXT = /(?:الدفع|ادفع|يدفع|دفع|اقبل|نقبل|يقبل|اخذ|استلم المبلغ|عند الاستلام|عند اللقاء)/u;

/**
 * The payment methods a seller states in their own words («أقبل كليك», «كاش عند الاستلام»,
 * «تحويل بنكي»). `answering` is true when the seller answers the payment question itself, so a
 * bare «كليك» counts; otherwise a payment word must appear in a payment context or alone.
 * Returns undefined when nothing was declared: no method is ever guessed.
 */
export function parseSellerAcceptedPayments(message: string, answering = false): AcceptedPayments | undefined {
  const normalized = normalizeSearch(message).replace(/[،,.!؟?]+/gu, " ").replace(/\s+/gu, " ").trim();
  if (!normalized) return undefined;
  const methods = new Set<AcceptedPaymentMethod>();
  if (CLIQ.test(` ${normalized} `)) methods.add("CLIQ");
  // «زين كاش» is a wallet brand, not cash.
  if (CASH.test(` ${normalized.replace(/زين كاش|e-?cash/giu, " ")} `)) methods.add("CASH");
  if (BANK.test(normalized)) methods.add("BANK_TRANSFER");
  if (WALLET.test(normalized)) methods.add("MOBILE_WALLET");
  if (!methods.size) return undefined;
  // Outside the payment question a payment word alone in a longer sentence is not a declaration
  // («ابي ابيع محفظة جلد» is a wallet for sale, not a payment method).
  const sentenceWords = normalized.split(" ").length;
  if (!answering && !PAYMENT_CONTEXT.test(normalized) && sentenceWords > 3) return undefined;
  if (!answering && methods.has("MOBILE_WALLET") && !PAYMENT_CONTEXT.test(normalized)) methods.delete("MOBILE_WALLET");
  if (!methods.size) return undefined;
  const note = cliqAliasNote(message);
  return { methods: ACCEPTED_PAYMENT_METHODS.filter((method) => methods.has(method)), ...(note ? { note } : {}) };
}

/** «كليك على الاسم ahmad.shop» / «اسم كليك: AHMAD22»: the alias the seller chose to share. */
function cliqAliasNote(message: string): string | undefined {
  const match = /(?:كليك|cliq)\s*[:：]?\s*(?:على\s+)?(?:(?:الاسم المستعار|الاسم|اسم|alias)\s*[:：]?\s*)?([A-Za-z][A-Za-z0-9._-]{2,29})/iu.exec(message);
  if (!match) return undefined;
  const alias = match[1]!;
  return clean(`اسم كليك: ${alias}`, NOTE_MAX);
}

/** «ما في طريقة محددة», «تخطى»: the seller chose not to declare a method (asked once). */
export function declinesPaymentDeclaration(message: string): boolean {
  const normalized = normalizeSearch(message).replace(/[،,.!؟?]+/gu, " ").replace(/\s+/gu, " ").trim();
  return /^(?:تخطي|تخطى|تجاوز|لاحقا|بعدين|لا|لا شكرا|مو مهم|مش مهم|غير محدد|اتفق معه|نتفق|بالاتفاق|حسب الاتفاق|ما في|ما عندي)$/u.test(normalized);
}
