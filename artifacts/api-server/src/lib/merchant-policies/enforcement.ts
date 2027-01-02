/**
 * G-12: merchant policies the server actually enforces. DINAR_MERCHANT_POLICIES is the kill switch:
 * on in development and tests unless "false"; in production only when set to "true". When off, the
 * policy routes return 404, the policy turn is skipped and nothing is enforced or displayed, so no
 * surface implies enforcement the server does not do.
 *
 * Enforced when on:
 *  - ORDERING_PAUSED (store): no new contact release and no new order;
 *  - OUT_OF_STOCK (with stock at zero): contact replaced by the merchant's own message;
 *  - MIN_ORDER: checked inside order creation, per business, under the business row lock.
 * Payment-related kinds (PAYMENT_METHODS, PAYMENT_GATEWAY, PAYOUT_DETAILS) follow DINAR_DEAL_PAYMENTS (off in 1.0).
 * Old orders are never touched: enforcement runs only when contact is shown or an order is created.
 */
import { and, eq, inArray } from "drizzle-orm";
import { businessProfiles, db, merchantPolicies } from "@workspace/db";
import { POLICY_KINDS, type PolicyKind } from "./kinds";

export function merchantPoliciesEnabled() {
  const value = process.env.DINAR_MERCHANT_POLICIES;
  if (value === "true") return true;
  if (value === "false") return false;
  return process.env.NODE_ENV !== "production";
}

export const PAYMENT_POLICY_KINDS: ReadonlySet<string> = new Set(["PAYMENT_METHODS", "PAYMENT_GATEWAY", "PAYOUT_DETAILS"]);

export class MerchantPolicyViolation extends Error {
  readonly status = 409;
  readonly expose = true;
  constructor(readonly code: "STORE_PAUSED" | "OUT_OF_STOCK" | "MIN_ORDER_NOT_MET", message: string, readonly detail: Record<string, unknown> = {}) {
    super(message);
    this.name = "MerchantPolicyViolation";
  }
}

type OfferLike = {
  id: string;
  businessProfileId: string | null;
  inventoryMode: string;
  availableQuantity: number | null;
  reservedQuantity: number;
  unitPriceMinor: number | null;
  data: { categoryId?: unknown } & Record<string, unknown>;
};

/** The most specific active rule (PRODUCT, CATEGORY, STORE), read inside the caller's transaction. */
async function ruleFor<K extends PolicyKind>(tx: any, businessId: string, kind: K, offer?: OfferLike) {
  const rows = await tx
    .select()
    .from(merchantPolicies)
    .where(and(eq(merchantPolicies.businessId, businessId), eq(merchantPolicies.kind, kind), eq(merchantPolicies.status, "ACTIVE")));
  const categoryId = typeof offer?.data?.categoryId === "string" ? offer.data.categoryId : undefined;
  const pick =
    rows.find((r: any) => r.scopeKind === "PRODUCT" && offer && r.scopeRef === offer.id) ??
    rows.find((r: any) => r.scopeKind === "CATEGORY" && categoryId && r.scopeRef === categoryId) ??
    rows.find((r: any) => r.scopeKind === "STORE");
  if (!pick) return null;
  const parsed = POLICY_KINDS[kind].rule.safeParse(pick.rule);
  return parsed.success ? (parsed.data as any) : null;
}

const outOfStock = (offer: OfferLike) => offer.inventoryMode === "LIMITED" && (offer.availableQuantity ?? 0) - offer.reservedQuantity <= 0;
const PAUSED_AR = "المتجر أوقف استقبال الطلبات مؤقتًا، فلا يمكن التواصل أو الطلب الآن.";

/** Why the seller's contact is withheld for this listing now, or null. Read-only. */
export async function contactBlock(offer: OfferLike, tx: any = db): Promise<{ code: string; message: string } | null> {
  if (!merchantPoliciesEnabled() || !offer.businessProfileId) return null;
  const pause = await ruleFor(tx, offer.businessProfileId, "ORDERING_PAUSED");
  if (pause?.paused) return { code: "STORE_PAUSED", message: pause.reason ? `${PAUSED_AR} (${pause.reason})` : PAUSED_AR };
  if (outOfStock(offer)) {
    const policy = await ruleFor(tx, offer.businessProfileId, "OUT_OF_STOCK", offer);
    if (policy) return { code: "OUT_OF_STOCK", message: policy.message };
  }
  return null;
}

/**
 * Inside order creation, after the listing rows are locked. Takes a shared lock on each business
 * row; confirming or revoking a policy takes the exclusive lock, so a pause confirmed concurrently
 * is either seen here or waits for this order to commit (never half-applied).
 */
export async function assertCheckoutPolicies(tx: any, offers: OfferLike[], lines: { listingId: string; quantity: number }[]) {
  if (!merchantPoliciesEnabled()) return;
  const businessIds = [...new Set(offers.map((o) => o.businessProfileId).filter((id): id is string => Boolean(id)))].sort();
  if (!businessIds.length) return;
  await tx.select({ id: businessProfiles.id }).from(businessProfiles).where(inArray(businessProfiles.id, businessIds)).orderBy(businessProfiles.id).for("share");
  for (const businessId of businessIds) {
    const own = offers.filter((o) => o.businessProfileId === businessId);
    const pause = await ruleFor(tx, businessId, "ORDERING_PAUSED");
    if (pause?.paused) throw new MerchantPolicyViolation("STORE_PAUSED", pause.reason ? `${PAUSED_AR} (${pause.reason})` : PAUSED_AR);
    for (const offer of own) {
      if (!outOfStock(offer)) continue;
      const policy = await ruleFor(tx, businessId, "OUT_OF_STOCK", offer);
      if (policy) throw new MerchantPolicyViolation("OUT_OF_STOCK", policy.message, { listingId: offer.id });
    }
    const min = await ruleFor(tx, businessId, "MIN_ORDER", own.length === 1 ? own[0] : undefined);
    if (min) {
      const quantity = lines.filter((l) => own.some((o) => o.id === l.listingId)).reduce((sum, l) => sum + l.quantity, 0);
      const amount = lines.reduce((sum, l) => sum + (own.find((o) => o.id === l.listingId)?.unitPriceMinor ?? 0) * l.quantity, 0);
      if (min.minQuantity !== undefined && quantity < min.minQuantity)
        throw new MerchantPolicyViolation("MIN_ORDER_NOT_MET", `أقل كمية يقبلها المتجر ${min.minQuantity} قطع؛ طلبك ${quantity}.`, { minQuantity: min.minQuantity, quantity });
      if (min.minAmountMinor !== undefined && amount < min.minAmountMinor)
        throw new MerchantPolicyViolation("MIN_ORDER_NOT_MET", "قيمة الطلب أقل من الحد الأدنى الذي يقبله المتجر.", { minAmountMinor: min.minAmountMinor, amountMinor: amount });
    }
  }
}

/** The fewest units this store sells of the listing, so an order form starts there. */
export async function minimumQuantity(offer: OfferLike, tx: any = db): Promise<number> {
  if (!merchantPoliciesEnabled() || !offer.businessProfileId) return 1;
  return Math.max(1, Number((await ruleFor(tx, offer.businessProfileId, "MIN_ORDER", offer))?.minQuantity ?? 1));
}

/** Confirm and revoke take this exclusive lock first, so checkout sees the policy change atomically. */
export async function lockBusinessForPolicyChange(tx: any, businessId: string) {
  await tx.select({ id: businessProfiles.id }).from(businessProfiles).where(eq(businessProfiles.id, businessId)).for("update");
}
