/**
 * Module 1 — Unified Multi-Seller Cart Engine.
 * - One cart across sellers, grouped by seller.
 * - Add by speech ("أضف هذا للسلة") or card button.
 * - Checkout opens one deal thread per seller with cash-on-delivery agreement card.
 * - Registered users: persistent (no expiry). Guests: 24h TTL.
 */
import { normalizeArabicCommerce } from "./normalize.ts";
import type {
  CartItem,
  CartState,
  CheckoutResult,
  DealThreadDraft,
  SellerCartGroup,
  UserTier,
} from "./types.ts";

export const GUEST_CART_TTL_MS = 24 * 60 * 60 * 1000;

const ADD_TO_CART_SPEECH_RE =
  /(?:^|\s)(?:اضف|ضيف|حط|احط|زد|زيد)\s+(?:هذا|هذه|هاد|هاي|المنتج|الاعلان|السلعه|الأول|الاول|الثاني|الثالث|قطعه)?\s*(?:الى|الي|لل|بال|ل|في|ب)?\s*(?:ال)?(?:سله|سلتي|عربه|العربه)(?:\s|$)/u;

export function isAddToCartSpeech(message: string): boolean {
  return ADD_TO_CART_SPEECH_RE.test(normalizeArabicCommerce(message));
}

export function createCart(ownerId: string, userTier: UserTier, nowMs: number): CartState {
  return {
    ownerId,
    userTier,
    items: [],
    createdAt: nowMs,
    updatedAt: nowMs,
    ...(userTier === "GUEST" ? { expiresAt: nowMs + GUEST_CART_TTL_MS } : {}),
  };
}

export function isCartExpired(cart: CartState, nowMs: number): boolean {
  return cart.userTier === "GUEST" && cart.expiresAt !== undefined && nowMs >= cart.expiresAt;
}

export function pruneExpiredCart(cart: CartState, nowMs: number): CartState {
  if (!isCartExpired(cart, nowMs)) return cart;
  return createCart(cart.ownerId, cart.userTier, nowMs);
}

/** Upgrades a guest cart to a registered user cart (removes 24h expiry, preserves items). */
export function promoteGuestCartToRegistered(
  cart: CartState,
  registeredUserId: string,
  nowMs: number,
): CartState {
  const active = pruneExpiredCart(cart, nowMs);
  return {
    ownerId: registeredUserId,
    userTier: "REGISTERED",
    items: active.items.map((item) => ({ ...item })),
    createdAt: active.createdAt,
    updatedAt: nowMs,
  };
}

export function addToCart(
  cart: CartState,
  incoming: Omit<CartItem, "addedAt">,
  nowMs: number,
): CartState {
  const base = pruneExpiredCart(cart, nowMs);
  const qty = Math.max(1, Math.floor(incoming.quantity));
  const idx = base.items.findIndex((i) => i.productId === incoming.productId);
  const nextItems =
    idx >= 0
      ? base.items.map((item, i) =>
          i === idx ? { ...item, quantity: item.quantity + qty } : item,
        )
      : [...base.items, { ...incoming, quantity: qty, addedAt: nowMs }];

  return {
    ...base,
    items: nextItems,
    updatedAt: nowMs,
    ...(base.userTier === "GUEST" ? { expiresAt: nowMs + GUEST_CART_TTL_MS } : {}),
  };
}

export function updateCartQuantity(
  cart: CartState,
  productId: string,
  quantity: number,
  nowMs: number,
): CartState {
  const base = pruneExpiredCart(cart, nowMs);
  const nextItems =
    quantity <= 0
      ? base.items.filter((item) => item.productId !== productId)
      : base.items.map((item) =>
          item.productId === productId ? { ...item, quantity: Math.floor(quantity) } : item,
        );

  return {
    ...base,
    items: nextItems,
    updatedAt: nowMs,
  };
}

export function removeFromCart(cart: CartState, productId: string, nowMs: number): CartState {
  return updateCartQuantity(cart, productId, 0, nowMs);
}

export function groupCartBySeller(cart: CartState): SellerCartGroup[] {
  const map = new Map<string, SellerCartGroup>();
  for (const item of cart.items) {
    const existing = map.get(item.sellerId);
    const lineTotal = item.unitPrice * item.quantity;
    if (existing) {
      existing.items.push(item);
      existing.subtotal = Number((existing.subtotal + lineTotal).toFixed(2));
      existing.itemCount += item.quantity;
    } else {
      map.set(item.sellerId, {
        sellerId: item.sellerId,
        sellerName: item.sellerName,
        currency: item.currency,
        items: [item],
        subtotal: Number(lineTotal.toFixed(2)),
        itemCount: item.quantity,
      });
    }
  }
  return [...map.values()];
}

export function getCartTotals(cart: CartState): {
  totalItems: number;
  sellerCount: number;
  totalsByCurrency: Record<string, number>;
} {
  const groups = groupCartBySeller(cart);
  const totalsByCurrency: Record<string, number> = {};
  let totalItems = 0;

  for (const group of groups) {
    totalItems += group.itemCount;
    totalsByCurrency[group.currency] = Number(
      ((totalsByCurrency[group.currency] ?? 0) + group.subtotal).toFixed(2),
    );
  }

  return {
    totalItems,
    sellerCount: groups.length,
    totalsByCurrency,
  };
}

/**
 * Checkout opens ONE deal thread per seller with the existing agreement card,
 * using Cash on Delivery (الدفع عند الاستلام).
 */
export function checkoutCart(
  cart: CartState,
  nowMs: number,
  threadIdFactory: (sellerId: string, index: number) => string = (sellerId, idx) =>
    `deal-${sellerId}-${nowMs}-${idx + 1}`,
): CheckoutResult {
  if (isCartExpired(cart, nowMs)) {
    return {
      ok: false,
      reason: "CART_EXPIRED",
      threads: [],
      remainingCart: createCart(cart.ownerId, cart.userTier, nowMs),
    };
  }
  if (cart.items.length === 0) {
    return {
      ok: false,
      reason: "EMPTY_CART",
      threads: [],
      remainingCart: cart,
    };
  }

  const groups = groupCartBySeller(cart);
  const threads: DealThreadDraft[] = groups.map((group, idx) => ({
    threadId: threadIdFactory(group.sellerId, idx),
    sellerId: group.sellerId,
    sellerName: group.sellerName,
    buyerId: cart.ownerId,
    currency: group.currency,
    totalAmount: group.subtotal,
    paymentMethod: "CASH_ON_DELIVERY",
    agreementCard: {
      titleAr: `اتفاق شراء مع ${group.sellerName}`,
      paymentLabelAr: "الدفع عند الاستلام",
      itemsSummary: group.items.map((item) => `${item.title} × ${item.quantity}`),
      totalAmount: group.subtotal,
      currency: group.currency,
    },
    items: group.items.map((i) => ({ ...i })),
    createdAt: nowMs,
  }));

  return {
    ok: true,
    threads,
    remainingCart: createCart(cart.ownerId, cart.userTier, nowMs),
  };
}
