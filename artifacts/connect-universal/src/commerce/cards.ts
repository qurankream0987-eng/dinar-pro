/**
 * Conversation card contract.
 *
 * A card is built from a persisted server object, never from model output. An action is offered
 * only when the merchant actually declares the capability behind it and the object is in a state
 * where the action makes sense — no decorative buttons.
 */
import { createHash } from "node:crypto";
import type {
  CanonicalProduct,
  CardAction,
  CardActionId,
  CardKind,
  MerchantLogo,
  ProductCard,
} from "./types";

export interface CardBuildInput {
  kind: CardKind;
  product: CanonicalProduct;
  /** Canonical capabilities that are executable right now (granted + verified + healthy). */
  executable: ReadonlySet<string>;
  refs?: ProductCard["refs"];
  displayState?: string;
}

const KIND_STATE: Record<CardKind, string> = {
  DISCOVERY: "اكتشاف — لم يُضف إلى سلة",
  PRODUCT: "تفاصيل منتج",
  CART_ITEM: "عنصر في السلة",
  CHECKOUT: "جلسة دفع",
  ORDER: "طلب مؤكَّد",
};

function action(id: CardActionId, capability: ProductCard["actions"][number]["capability"], enabled: boolean, reason?: string): CardAction {
  return {
    id,
    enabled,
    capability,
    requiresConfirmation: capability === "checkout.prepare" || capability === "checkout.redirect",
    ...(enabled ? {} : { reason: reason ?? "القدرة غير متاحة لدى هذا التاجر" }),
  };
}

export function buildProductCard(input: CardBuildInput): ProductCard {
  const { product, executable, kind } = input;
  const has = (id: string) => executable.has(id);
  const sells = product.availability === "IN_STOCK" || product.availability === "BACKORDER";
  const fresh = product.freshness === "LIVE" || product.freshness === "CACHED";

  const actions: CardAction[] = [
    action("VIEW_DETAILS", "product.read", has("product.read")),
    action("SELECT_VARIANT", "product.read", has("product.read") && product.variants.length > 1),
    action(
      "ADD_TO_CART",
      "cart.update",
      has("cart.update") && sells && fresh,
      !has("cart.update") ? "التاجر لا يسمح بتعديل السلة" : !sells ? "المنتج غير متوفر" : "بيانات المنتج قديمة",
    ),
    action(
      "BUY_NOW",
      "checkout.prepare",
      has("checkout.prepare") && sells && fresh,
      !has("checkout.prepare") ? "التاجر لا يوفّر جلسة دفع عبر الواجهة" : !sells ? "المنتج غير متوفر" : "تحقق من السعر أولًا",
    ),
    action("VIEW_STORE", null, Boolean(product.productUrl), "لا يوجد رابط منتج موثّق"),
    action("CONTINUE_CHECKOUT", "checkout.read", has("checkout.read") && Boolean(input.refs?.checkoutSessionId)),
    action("VIEW_ORDER", "order.read", has("order.read") && Boolean(input.refs?.orderId)),
  ];

  const cardId = createHash("sha256")
    .update(JSON.stringify([kind, product.merchantId, product.productId, input.refs ?? {}]))
    .digest("hex")
    .slice(0, 32);

  return {
    cardId,
    kind,
    merchant: {
      merchantId: product.merchantId,
      name: product.merchantName,
      domain: product.merchantDomain,
      logo: product.merchantLogo,
      verified: product.merchantLogo.verified,
    },
    product: {
      productId: product.productId,
      title: product.title,
      image: product.images[0] ?? null,
      price: product.verifiedPrice,
      availability: product.availability,
      selectedOptions: product.selectedOptions,
      source: product.productSource,
      productUrl: product.productUrl,
    },
    actions,
    freshness: product.freshness,
    refs: input.refs ?? {},
    displayState: input.displayState ?? KIND_STATE[kind],
  };
}

/** A neutral card when a merchant has no verified logo: no image is invented, no favicon is guessed. */
export function merchantFallback(name: string, domain: string, merchantId: string): MerchantLogo {
  return { url: null, verified: false, kind: "FALLBACK", reason: `شعار غير موثّق لـ${name} (${domain})` };
}
