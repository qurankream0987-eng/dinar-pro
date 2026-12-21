/**
 * Commerce v2 — pure TypeScript domain types.
 * Zero DB, server, payment, or model dependencies.
 */

export type UserTier = "GUEST" | "REGISTERED";

export interface CartItem {
  productId: string;
  sellerId: string;
  sellerName: string;
  title: string;
  unitPrice: number;
  currency: string;
  quantity: number;
  imageUrl?: string;
  addedAt: number;
}

export interface CartState {
  ownerId: string;
  userTier: UserTier;
  items: CartItem[];
  createdAt: number;
  updatedAt: number;
  /** Epoch ms when cart expires (24h for GUEST, undefined for REGISTERED). */
  expiresAt?: number;
}

export interface SellerCartGroup {
  sellerId: string;
  sellerName: string;
  currency: string;
  items: CartItem[];
  subtotal: number;
  itemCount: number;
}

export interface DealThreadDraft {
  threadId: string;
  sellerId: string;
  sellerName: string;
  buyerId: string;
  currency: string;
  totalAmount: number;
  paymentMethod: "CASH_ON_DELIVERY";
  agreementCard: {
    titleAr: string;
    paymentLabelAr: string;
    itemsSummary: string[];
    totalAmount: number;
    currency: string;
  };
  items: CartItem[];
  createdAt: number;
}

export interface CheckoutResult {
  ok: boolean;
  reason?: "EMPTY_CART" | "CART_EXPIRED";
  threads: DealThreadDraft[];
  remainingCart: CartState;
}

// ── 2. Seller Orders ─────────────────────────────────────────────────────────
export type SellerOrderStatus = "NEW" | "AWAITING_REPLY" | "AGREED" | "CLOSED";

export type SellerOrderAction = "REPLY" | "CONFIRM" | "DECLINE";

export interface SellerOrder {
  orderId: string;
  productId: string;
  productTitle: string;
  buyerId: string;
  buyerName: string;
  status: SellerOrderStatus;
  amount: number;
  currency: string;
  createdAt: number;
  updatedAt: number;
  lastSellerNote?: string;
}

export interface SellerOrdersFilter {
  status?: SellerOrderStatus;
  todayOnly?: boolean;
  nowMs?: number;
}

export interface SellerOrdersSummary {
  total: number;
  counts: Record<SellerOrderStatus, number>;
  orders: SellerOrder[];
  appliedFilter: SellerOrdersFilter;
}

// ── 3. Promo Carousel ────────────────────────────────────────────────────────
export interface PromoSlide {
  adId: string;
  titleAr: string;
  subtitleAr?: string;
  ctaLabelAr: string;
  sponsoredLabelAr: string;
  imageUrl?: string;
  targetUrl?: string;
}

export interface PromoCarouselState {
  slides: PromoSlide[];
  activeIndex: number;
  paused: boolean;
  pausedAt?: number;
  lastInteractionAt?: number;
  reducedMotion: boolean;
  /** Ad IDs whose impression timer started while visible >= 50%. */
  visibleSinceByAdId: Record<string, number>;
  /** Current intersection ratio [0..1] for the active slide. */
  visibilityRatio: number;
}

export interface ImpressionLedger {
  /** Key: `${userId}:${adId}:${YYYY-MM-DD}` -> count */
  counts: Record<string, number>;
}

// ── 4. Interest-Based Ads ────────────────────────────────────────────────────
export type GeneralInterestCategory =
  | "food"
  | "sports"
  | "electronics"
  | "fashion"
  | "home"
  | "automotive"
  | "beauty"
  | "travel"
  | "kids"
  | "books";

export type SensitiveTopic =
  | "health"
  | "religion"
  | "politics"
  | "finances"
  | "legal"
  | "adult"
  | "personal_crisis";

export interface InterestProfileEntry {
  category: GeneralInterestCategory;
  score: number;
  updatedAt: number;
  disabled: boolean;
}

/**
 * Privacy-first interest profile.
 * Contains ONLY general categories and scores — NEVER raw conversation text.
 */
export interface UserInterestProfile {
  userId: string;
  entries: Partial<Record<GeneralInterestCategory, InterestProfileEntry>>;
}

export interface InterestAdCandidate {
  adId: string;
  category: GeneralInterestCategory;
  titleAr: string;
  ctaLabelAr: string;
  isNearby?: boolean;
  distanceKm?: number;
  city?: string;
  sponsored: true;
  imageUrl?: string;
}

export interface InterestAdMatchResult {
  blockedBySensitiveTopic: boolean;
  sensitiveTopic?: SensitiveTopic;
  inferredCategory?: GeneralInterestCategory;
  ad?: InterestAdCandidate;
  headlineAr?: string;
  sponsoredLabelAr?: "ممول";
  whyTextAr?: string;
  optOutCategory?: GeneralInterestCategory;
  optOutLabelAr?: string;
}

// ── 5. Smart Suggestions ─────────────────────────────────────────────────────
export type SuggestionSource = "CO_PURCHASE" | "CO_VIEW" | "COMPLEMENTARY_CATEGORY";

export interface CatalogProduct {
  productId: string;
  titleAr: string;
  category: string;
  price: number;
  currency: string;
  paid?: boolean;
  imageUrl?: string;
  sellerName?: string;
}

export interface CoActivityGraph {
  /** productId -> list of co-purchased productIds */
  coPurchase: Record<string, string[]>;
  /** productId -> list of co-viewed productIds */
  coView: Record<string, string[]>;
  /** category -> ordered complementary categories */
  complementaryCategories: Record<string, string[]>;
}

export interface SmartSuggestion {
  product: CatalogProduct;
  source: SuggestionSource;
  score: number;
  paid: boolean;
  sponsoredLabelAr?: "ممول";
  reasonAr: string;
}
