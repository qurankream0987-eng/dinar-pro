/**
 * Canonical commerce vocabulary.
 *
 * Nothing in this file names a merchant platform. A provider maps its own operation onto one of
 * these identifiers; the engine, the permission model and the conversation cards only ever see the
 * canonical form.
 */

export type CapabilityFamily = "COMMERCE" | "GENERAL";

/** Canonical capability identifiers. These are names, not promises that a provider supports them. */
export const CANONICAL_CAPABILITIES = [
  // commerce
  "product.search",
  "product.read",
  "product.create",
  "product.update",
  "product.delete",
  "inventory.read",
  "inventory.update",
  "price.read",
  "price.update",
  "cart.create",
  "cart.read",
  "cart.update",
  "checkout.prepare",
  "checkout.read",
  "checkout.redirect",
  "checkout.complete",
  "order.create",
  "order.read",
  "order.update",
  "order.cancel",
  "shipment.read",
  "shipment.track",
  "customer.read",
  // general services
  "files.read",
  "files.write",
  "calendar.read",
  "calendar.write",
  "messages.read",
  "messages.send",
  "documents.read",
  "documents.create",
  "workflow.execute",
  "reports.read",
] as const;

export type CanonicalCapabilityId = (typeof CANONICAL_CAPABILITIES)[number];

export type CapabilityKind = "READ" | "WRITE" | "EXECUTE";

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export type IdempotencyMode = "NONE" | "KEYED" | "UNKNOWN";

export interface CapabilityDefinition {
  id: CanonicalCapabilityId;
  family: CapabilityFamily;
  title: string;
  description: string;
  kind: CapabilityKind;
  risk: RiskLevel;
  /** Sensitive operations need an explicit end-user confirmation bound to the arguments. */
  requiresConfirmation: boolean;
  idempotency: IdempotencyMode;
  /** Provider-neutral scope names. An adapter maps these to real scopes. */
  scopes: string[];
  /** The capability family implies money movement. Never executed by this engine. */
  financial: boolean;
}

/** Where a product fact came from. `MANUAL` is a merchant-entered catalogue, still server-owned. */
export type ProductSource = "NATIVE" | "SHOPIFY" | "SALLA" | "UCP" | "OPENAPI" | "MCP" | "MANUAL";

export type Availability = "IN_STOCK" | "OUT_OF_STOCK" | "BACKORDER" | "UNKNOWN";

/** A fact is only `LIVE` when it was fetched and verified in this request cycle. */
export type Freshness = "LIVE" | "CACHED" | "STALE" | "UNAVAILABLE";

/** Money in integer minor units. Floats are rejected so a price can never be silently rounded. */
export interface Money {
  amount: number;
  currency: string;
}

export interface MerchantLogo {
  url: string | null;
  verified: boolean;
  kind: "VERIFIED_ASSET" | "FALLBACK";
  reason?: string;
}

export interface MerchantIdentity {
  merchantId: string;
  tenantId: string;
  name: string;
  /** Registrable hostname, lowercased, no scheme, no path. */
  domain: string;
  logo: MerchantLogo;
  /** True only when domain ownership was checked by a mechanism we can point at. */
  verified: boolean;
  verificationMethod: "DNS_TXT" | "WELL_KNOWN" | "SIGNED_CATALOG" | "NONE";
  source: ProductSource;
  /** Canonical capabilities this merchant's adapter actually declares. */
  declaredCapabilities: CanonicalCapabilityId[];
}

export interface ProductVariant {
  id: string;
  title: string;
  /** Option name → option value, e.g. { size: "M", color: "black" }. */
  options: Record<string, string>;
  price: Money;
  availability: Availability;
  sku?: string;
}

export interface CanonicalProduct {
  productId: string;
  merchantId: string;
  storeId: string;
  title: string;
  description: string;
  images: string[];
  brand: string | null;
  category: string | null;
  variants: ProductVariant[];
  selectedOptions: Record<string, string>;
  verifiedPrice: Money;
  currency: string;
  availability: Availability;
  inventoryStatus: "TRACKED" | "UNTRACKED" | "UNKNOWN";
  merchantName: string;
  merchantLogo: MerchantLogo;
  merchantDomain: string;
  productSource: ProductSource;
  productUrl: string | null;
  checkoutCapability: CanonicalCapabilityId | null;
  fulfillmentCapabilities: CanonicalCapabilityId[];
  lastVerifiedAt: string;
  freshness: Freshness;
  /** Provider-native identifiers kept for traceability, never used as authority. */
  providerRefs: { productId: string; variantIds?: string[]; url?: string };
  /** Digest of the normalized snapshot; changes force a revalidation before checkout. */
  digest: string;
}

export type CardKind = "DISCOVERY" | "PRODUCT" | "CART_ITEM" | "CHECKOUT" | "ORDER";

export type CardActionId =
  | "VIEW_DETAILS"
  | "SELECT_VARIANT"
  | "ADD_TO_CART"
  | "BUY_NOW"
  | "VIEW_STORE"
  | "CONTINUE_CHECKOUT"
  | "VIEW_ORDER";

export interface CardAction {
  id: CardActionId;
  enabled: boolean;
  /** The canonical capability that must be executable for this action to be offered. */
  capability: CanonicalCapabilityId | null;
  requiresConfirmation: boolean;
  reason?: string;
}

export interface ProductCard {
  cardId: string;
  kind: CardKind;
  merchant: {
    merchantId: string;
    name: string;
    domain: string;
    logo: MerchantLogo;
    verified: boolean;
  };
  product: {
    productId: string;
    title: string;
    image: string | null;
    price: Money;
    availability: Availability;
    selectedOptions: Record<string, string>;
    source: ProductSource;
    productUrl: string | null;
  };
  actions: CardAction[];
  freshness: Freshness;
  /** Server ids for the business object this card represents. Never client-invented. */
  refs: { cartId?: string; cartItemId?: string; checkoutSessionId?: string; orderId?: string };
  /** Human-readable states that must not be merged: a card is one of these, never several. */
  displayState: string;
}

export interface CartItem {
  id: string;
  cartId: string;
  merchantId: string;
  productId: string;
  variantId: string;
  title: string;
  image: string | null;
  quantity: number;
  unitPrice: Money;
  availability: Availability;
  freshness: Freshness;
  selectedOptions: Record<string, string>;
  addedAt: string;
  updatedAt: string;
}

export interface MerchantSubCart {
  merchantId: string;
  merchantName: string;
  merchantDomain: string;
  merchantLogo: MerchantLogo;
  currency: string | null;
  items: CartItem[];
  subtotal: Money | null;
  checkoutCapability: CanonicalCapabilityId | null;
  /** Why this sub-cart cannot be checked out yet, if it cannot. */
  blockers: string[];
}

export interface Cart {
  cartId: string;
  tenantId: string;
  userId: string;
  subCarts: MerchantSubCart[];
  /** Only present when every sub-cart shares one currency and every price is verified. */
  combinedSubtotal: Money | null;
  multiMerchant: boolean;
  multiCurrency: boolean;
  itemCount: number;
  updatedAt: string;
}

export const CHECKOUT_STATES = [
  "DRAFT",
  "VALIDATING",
  "READY_FOR_REVIEW",
  "REQUIRES_BUYER_INPUT",
  "REQUIRES_MERCHANT_HANDOFF",
  "PENDING_CONFIRMATION",
  "COMPLETED",
  "FAILED",
  "CANCELLED",
  "EXPIRED",
] as const;

export type CheckoutState = (typeof CHECKOUT_STATES)[number];

export interface CheckoutLine {
  productId: string;
  variantId: string;
  title: string;
  quantity: number;
  unitPrice: Money;
  lineTotal: Money;
  selectedOptions: Record<string, string>;
  availability: Availability;
}

export interface CheckoutReview {
  sessionId: string;
  merchant: { merchantId: string; name: string; domain: string; logo: MerchantLogo };
  lines: CheckoutLine[];
  subtotal: Money | null;
  shipping: Money | null;
  tax: Money | null;
  discount: Money | null;
  total: Money | null;
  currency: string | null;
  fulfillment: string | null;
  outstandingInput: string[];
  /** A redirect/URL is not an order; the review says so explicitly. */
  orderCreated: false;
  paymentExecution: "DISABLED";
}

export interface CheckoutSession {
  id: string;
  tenantId: string;
  userId: string;
  cartId: string;
  merchantId: string;
  state: CheckoutState;
  currency: string | null;
  lines: CheckoutLine[];
  totals: { subtotal: Money | null; shipping: Money | null; tax: Money | null; discount: Money | null; total: Money | null };
  fulfillment: string | null;
  outstandingInput: string[];
  handoffUrl: string | null;
  providerRef: string | null;
  orderId: string | null;
  failureCode: string | null;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
}

export const ORDER_STATES = [
  "CHECKOUT_CREATED",
  "ORDER_SUBMITTED",
  "ORDER_CONFIRMED",
  "PROCESSING",
  "SHIPPED",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
  "RETURNED",
] as const;

export type OrderState = (typeof ORDER_STATES)[number];

export interface OrderEvent {
  at: string;
  state: OrderState;
  source: "PROVIDER" | "MERCHANT" | "SYSTEM";
  note?: string;
}

export interface OrderRecord {
  id: string;
  tenantId: string;
  userId: string;
  merchantId: string;
  checkoutSessionId: string;
  providerOrderId: string | null;
  /** `true` only when a provider response or signed webhook confirmed the order. */
  confirmed: boolean;
  state: OrderState;
  total: Money | null;
  currency: string | null;
  placedAt: string | null;
  updatedAt: string;
  events: OrderEvent[];
  trackingUrl: string | null;
}
