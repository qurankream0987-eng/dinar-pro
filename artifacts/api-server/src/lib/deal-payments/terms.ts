/**
 * P2 item 2 — the consolidated deal agreement (owner approval 04/12).
 *
 * One versioned record per order of what buyer and seller agree: items, quantities, final total,
 * currency, handover method, place, time and the directly agreed payment method. JassimAI
 * suggests, organises and records; it never receives, holds or moves money.
 *
 *   - Terms come from the order's own records (items, total, fulfilment, agreed payment method)
 *     plus the place and time the parties wrote. The model never authors terms.
 *   - Owner decision 04/12: no approval is implied. Preparing a version records no approval, not
 *     even the preparer's; each party reviews and approves the same version explicitly. AGREED
 *     needs both approvals on that version (also a CHECK in 0085).
 *   - A material change is a new version: the open version becomes SUPERSEDED and both approvals
 *     start empty. A version's terms never change after insert (trigger in 0085).
 *   - When the records change after a version was proposed, the version is shown as outdated and
 *     cannot be approved; either party proposes the new version.
 *   - No phone, account or IBAN numbers in the free-text place and time.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { dealPaymentsEnabled, dealTermsEnabled } from "./flag";
import { dealPaymentAgreements, dealTermsVersions, orderFulfillments, orders } from "@workspace/db";
import { methodLabel } from "./catalog";

type Order = typeof orders.$inferSelect;
type Agreement = typeof dealPaymentAgreements.$inferSelect;
type Version = typeof dealTermsVersions.$inferSelect;
type Role = "BUYER" | "SELLER";

export class DealTermsError extends Error {
  readonly expose = true;
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
    this.name = "DealTermsError";
  }
}
const refuse = (status: number, code: string, message: string): never => {
  throw new DealTermsError(status, code, message);
};

export type DealTerms = {
  items: { title: string; quantity: number; unitPrice: string | null; total: string | null }[];
  total: string;
  currency: string;
  handoverMethod: string | null;
  paymentMethod: { code: string; label: string } | null;
  place: string | null;
  time: string | null;
};

export type TermsDiffItem = { key: string; label: string; before: string; after: string };

const HANDOVER_LABELS: Record<string, string> = { PICKUP: "استلام شخصي", SELLER_DELIVERY: "توصيل من البائع", COURIER: "مندوب توصيل", EXTERNAL_PROVIDER: "شركة توصيل" };
const STATUS_LABELS: Record<string, string> = { PROPOSED: "بانتظار موافقة الطرفين", AGREED: "اتفاق نهائي بموافقة الطرفين", SUPERSEDED: "نسخة سابقة", CANCELLED: "ملغى" };
const TERMS_OPEN_ORDER = new Set(["CREATED", "PAYMENT_PENDING", "ACCEPTED", "IN_PROGRESS", "SELLER_MARKED_DELIVERED", "BUYER_CONFIRMED"]);
const CLOSED_ORDER = new Set(["CANCELLED", "NOT_COMPLETED", "REJECTED", "EXPIRED", "REFUNDED"]);
/** G-11 (payments off): a non-binding record of agreed details, never a payment contract. */
export const TERMS_RECORD_NOTICE = "هذا سجل غير ملزم لتفاصيل اتفقتما عليها (المنتج والكمية والسعر والتسليم)، وليس عقد دفع. الدفع والتسليم بينكما مباشرة، ولا يستلم جاسم أي مبلغ.";
export const TERMS_NOTICE = "الاتفاق سجل لما وافق عليه الطرفان. الدفع مباشر بينكما، ولا يستلم جاسم الأموال ولا يحتفظ بها ولا يحوّلها.";

/** Free text for place or time: short, one line, and never a phone, account or IBAN number. */
export function cleanTermsText(value: string | null | undefined, field: "place" | "time"): string | null {
  if (value === undefined || value === null) return null;
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (!text) return null;
  if (text.length > 80) refuse(400, "TERMS_TEXT_TOO_LONG", field === "place" ? "مكان التسليم أطول من 80 حرفًا." : "موعد التسليم أطول من 80 حرفًا.");
  const digits = text.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[\s\-+().]/g, "");
  if (/\d{7,}/.test(digits) || /[A-Z]{2}\d{2}[A-Z0-9]{10,}/i.test(digits))
    refuse(400, "TERMS_SENSITIVE_NUMBER", "لا تكتب أرقام هواتف أو حسابات في الاتفاق؛ بيانات الدفع لها مساحة محمية داخل البطاقة.");
  return text;
}

/** The terms the records state now; place and time come from the party, never from the model. */
async function termsFromRecords(tx: any, order: Order, agreement: Agreement | undefined, place: string | null, time: string | null): Promise<DealTerms> {
  const scale = order.minorUnitScale;
  const money = (minor: number) => (minor / 10 ** scale).toFixed(scale);
  const [fulfilment] = await tx.select({ method: orderFulfillments.method }).from(orderFulfillments).where(eq(orderFulfillments.orderId, order.id));
  const rawItems = (Array.isArray(order.data?.items) ? order.data.items : []) as { listingTitle?: string; quantity?: number; unitPrice?: string; total?: string }[];
  const items = rawItems.length
    ? rawItems.map((i) => ({ title: String(i.listingTitle ?? "").slice(0, 120), quantity: Number(i.quantity ?? 0), unitPrice: i.unitPrice ?? null, total: i.total ?? null }))
    : [{ title: String(order.data?.listingTitle ?? "").slice(0, 120), quantity: order.quantity, unitPrice: null, total: money(order.subtotalMinor) }];
  const agreed = agreement?.agreedMethod ? { code: agreement.agreedMethod, label: methodLabel(agreement.agreedMethod, agreement.agreedLabel) } : null;
  return {
    items,
    total: money(order.subtotalMinor),
    currency: order.currencyCode,
    handoverMethod: fulfilment?.method ?? null,
    paymentMethod: agreed,
    place,
    time,
  };
}

/** Key-sorted JSON: jsonb does not keep key order, so stored and rebuilt terms must compare canonically. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.keys(value as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(value ?? null);
}
const recordsPart = (t: DealTerms) => canonical([t.items, t.total, t.currency, t.handoverMethod, t.paymentMethod?.code ?? null]);
const hashOf = (t: DealTerms) => createHash("sha256").update(canonical(t)).digest("hex");
const asTerms = (raw: unknown) => raw as DealTerms;

function itemsText(t: DealTerms) {
  return t.items.map((i) => `${i.title} × ${i.quantity}`).join("، ") || "—";
}

/** Plain lines for the card, in the order a person reads an agreement. */
export function termsLines(t: DealTerms) {
  return [
    { key: "items", label: "المنتجات والكمية", value: itemsText(t) },
    { key: "total", label: "السعر النهائي", value: `${t.total} ${t.currency}` },
    { key: "handover", label: "طريقة التسليم", value: t.handoverMethod ? HANDOVER_LABELS[t.handoverMethod] ?? t.handoverMethod : "يتفق عليها الطرفان" },
    { key: "place", label: "مكان التسليم", value: t.place ?? "لم يُحدد" },
    { key: "time", label: "موعد التسليم", value: t.time ?? "لم يُحدد" },
    { key: "payment", label: "طريقة الدفع (مباشرة بين الطرفين)", value: t.paymentMethod?.label ?? "لم يُتفق عليها" },
  ];
}

/** Server-side diff in Google's AgreementDiffItem shape ({key, label, before, after}). */
export function diffTerms(previous: DealTerms, current: DealTerms): TermsDiffItem[] {
  const before = termsLines(previous);
  return termsLines(current).flatMap((line, i) => (line.value !== before[i]!.value ? [{ key: line.key, label: line.label, before: before[i]!.value, after: line.value }] : []));
}

async function versionsOf(tx: any, orderId: string): Promise<Version[]> {
  return tx.select().from(dealTermsVersions).where(eq(dealTermsVersions.orderId, orderId)).orderBy(desc(dealTermsVersions.version));
}

async function agreementOf(tx: any, orderId: string): Promise<Agreement | undefined> {
  // G-11: with payments off the record carries no payment method and never reads or creates one.
  if (!dealPaymentsEnabled()) return undefined;
  const [row] = await tx.select().from(dealPaymentAgreements).where(eq(dealPaymentAgreements.orderId, orderId));
  return row;
}

/**
 * Propose the consolidated terms. The caller holds the order row lock (FOR UPDATE) and has checked
 * that the actor is a party. Proposing the same terms as the open version changes nothing.
 */
export async function proposeTerms(tx: any, order: Order, role: Role, actorId: string, input: { place?: string | null; time?: string | null }) {
  if (!TERMS_OPEN_ORDER.has(order.status)) refuse(409, "TERMS_ORDER_CLOSED", "لا يمكن تعديل الاتفاق بعد إغلاق الطلب أو اكتماله.");
  const agreement = await agreementOf(tx, order.id);
  if (!dealTermsEnabled()) refuse(404, "TERMS_DISABLED", "سجل الاتفاق غير متاح حاليًا.");
  if (dealPaymentsEnabled() && !agreement?.agreedMethod) refuse(409, "TERMS_NEED_PAYMENT_METHOD", "اتفقا أولًا على طريقة الدفع في بطاقة الصفقة، ثم أجهّز الاتفاق النهائي.");
  const versions = await versionsOf(tx, order.id);
  const open = versions.find((v) => v.status === "PROPOSED" || v.status === "AGREED");
  const openTerms = open ? asTerms(open.terms) : undefined;
  // Place and time the party did not restate carry over from the open version.
  const place = input.place !== undefined ? cleanTermsText(input.place, "place") : openTerms?.place ?? null;
  const time = input.time !== undefined ? cleanTermsText(input.time, "time") : openTerms?.time ?? null;
  const terms = await termsFromRecords(tx, order, agreement, place, time);
  const termsHash = hashOf(terms);
  if (open && open.termsHash === termsHash) return { version: open, created: false, changes: [] as TermsDiffItem[] };
  const now = new Date();
  if (open) {
    await tx.update(dealTermsVersions).set({ status: "SUPERSEDED", closedAt: now, updatedAt: now }).where(and(eq(dealTermsVersions.id, open.id), inArray(dealTermsVersions.status, ["PROPOSED", "AGREED"])));
  }
  const [created] = await tx
    .insert(dealTermsVersions)
    .values({
      id: randomUUID(),
      orderId: order.id,
      marketId: order.marketId,
      buyerId: order.buyerId,
      sellerId: order.sellerId,
      version: (versions[0]?.version ?? 0) + 1,
      terms,
      termsHash,
      proposedByRole: role,
      proposedBy: actorId,
      // No implied approval: both parties, the preparer included, approve this version explicitly.
      buyerApprovedAt: null,
      sellerApprovedAt: null,
      status: "PROPOSED",
      supersedesId: open?.id ?? null,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  return { version: created as Version, created: true, changes: openTerms ? diffTerms(openTerms, terms) : [] };
}

/** One party's explicit approval of a named version. Refused for a superseded or outdated version. */
export async function approveTerms(tx: any, order: Order, role: Role, expectedVersion?: number) {
  if (!dealTermsEnabled()) refuse(404, "TERMS_DISABLED", "سجل الاتفاق غير متاح حاليًا.");
  const versions = await versionsOf(tx, order.id);
  const open = versions.find((v) => v.status === "PROPOSED" || v.status === "AGREED");
  if (!open) refuse(409, "TERMS_NONE", "لا يوجد اتفاق مقترح بعد. اكتب «جهز الاتفاق النهائي» لعرضه على الطرفين.");
  if (expectedVersion !== undefined && expectedVersion !== open!.version)
    refuse(409, "TERMS_VERSION_CHANGED", `النسخة ${expectedVersion} لم تعد الحالية؛ النسخة الحالية ${open!.version}. راجعها قبل الموافقة.`);
  const agreement = await agreementOf(tx, order.id);
  const now = await termsFromRecords(tx, order, agreement, asTerms(open!.terms).place, asTerms(open!.terms).time);
  if (recordsPart(now) !== recordsPart(asTerms(open!.terms)))
    refuse(409, "TERMS_OUTDATED", "تغيّرت تفاصيل الطلب أو الدفع منذ هذه النسخة. اكتب «جهز الاتفاق النهائي» لإصدار نسخة جديدة.");
  const already = role === "BUYER" ? open!.buyerApprovedAt : open!.sellerApprovedAt;
  if (already) return { version: open!, changed: false };
  const at = new Date();
  const buyerApprovedAt = role === "BUYER" ? at : open!.buyerApprovedAt;
  const sellerApprovedAt = role === "SELLER" ? at : open!.sellerApprovedAt;
  const [updated] = await tx
    .update(dealTermsVersions)
    .set({ buyerApprovedAt, sellerApprovedAt, status: buyerApprovedAt && sellerApprovedAt ? "AGREED" : "PROPOSED", updatedAt: at })
    .where(and(eq(dealTermsVersions.id, open!.id), eq(dealTermsVersions.status, "PROPOSED")))
    .returning();
  if (!updated) refuse(409, "TERMS_VERSION_CHANGED", "تغيّر الاتفاق أثناء الموافقة. راجع النسخة الحالية.");
  return { version: updated as Version, changed: true };
}

/** The terms section of the deal card for one party. Read-only except closing a version of a closed order. */
export async function termsView(tx: any, order: Order, role: Role, agreement: Agreement | undefined) {
  const payments = dealPaymentsEnabled();
  if (!payments) agreement = undefined;
  const notice = payments ? TERMS_NOTICE : TERMS_RECORD_NOTICE;
  let versions = await versionsOf(tx, order.id);
  const openIndex = versions.findIndex((v) => v.status === "PROPOSED" || v.status === "AGREED");
  if (openIndex >= 0 && CLOSED_ORDER.has(order.status) && versions[openIndex]!.status === "PROPOSED") {
    const at = new Date();
    await tx.update(dealTermsVersions).set({ status: "CANCELLED", closedAt: at, updatedAt: at }).where(and(eq(dealTermsVersions.id, versions[openIndex]!.id), eq(dealTermsVersions.status, "PROPOSED")));
    versions = await versionsOf(tx, order.id);
  }
  const current = versions.find((v) => v.status === "PROPOSED" || v.status === "AGREED") ?? versions[0];
  const orderOpen = TERMS_OPEN_ORDER.has(order.status);
  const canPropose = dealTermsEnabled() && orderOpen && (!payments || Boolean(agreement?.agreedMethod));
  if (!current) {
    return {
      current: null,
      previousVersion: null,
      changes: [] as TermsDiffItem[],
      actions: canPropose ? ["PROPOSE_TERMS"] : [],
      hint: canPropose ? "اطلب «جهز الاتفاق النهائي» لجمع الشروط في نسخة واحدة يوافق عليها الطرفان." : !payments || agreement?.agreedMethod ? null : "يُجهَّز الاتفاق النهائي بعد الاتفاق على طريقة الدفع.",
      notice,
    };
  }
  const terms = asTerms(current.terms);
  const records = await termsFromRecords(tx, order, agreement, terms.place, terms.time);
  const outdated = (current.status === "PROPOSED" || current.status === "AGREED") && recordsPart(records) !== recordsPart(terms);
  const previous = versions.find((v) => v.version < current.version);
  const approvals = { buyer: Boolean(current.buyerApprovedAt), seller: Boolean(current.sellerApprovedAt) };
  const mine = role === "BUYER" ? approvals.buyer : approvals.seller;
  const awaiting: Role[] = current.status === "PROPOSED" ? [...(approvals.seller ? [] : ["SELLER" as const]), ...(approvals.buyer ? [] : ["BUYER" as const])] : [];
  return {
    current: {
      version: current.version,
      status: current.status,
      statusLabel: outdated ? "تغيّرت التفاصيل — يلزم إصدار نسخة جديدة" : STATUS_LABELS[current.status] ?? current.status,
      lines: termsLines(terms),
      proposedBy: current.proposedByRole as Role,
      approvals,
      awaiting,
      outdated,
      agreedAt: current.status === "AGREED" ? current.updatedAt.toISOString() : null,
      createdAt: current.createdAt.toISOString(),
    },
    previousVersion: previous?.version ?? null,
    changes: previous ? diffTerms(asTerms(previous.terms), terms) : [],
    actions: [
      ...(current.status === "PROPOSED" && !mine && !outdated && orderOpen ? ["APPROVE_TERMS"] : []),
      ...(canPropose && (outdated || current.status !== "AGREED") ? ["PROPOSE_TERMS"] : []),
    ],
    hint: !outdated
      ? null
      : canPropose
        ? "تغيّرت تفاصيل الطلب أو الدفع منذ هذه النسخة؛ اكتب «جهز الاتفاق النهائي» لإصدار نسخة جديدة."
        : "تغيّرت طريقة الدفع منذ هذه النسخة؛ بعد اتفاقكما على الطريقة الجديدة يُصدر الاتفاق في نسخة جديدة.",
    notice,
  };
}
