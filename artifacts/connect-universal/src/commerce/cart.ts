/**
 * Universal cart.
 *
 * One user-facing cart, but the persisted unit is a merchant sub-cart: prices, availability and
 * checkout belong to one merchant at a time. The cart never stores a total that a merchant did not
 * provide, and it never merges two currencies into one number.
 */
import { randomUUID } from "node:crypto";
import { ConnectError } from "../core/errors";
import { variantById } from "./product";
import type { CommerceStore, CartItemRow, CartItemSnapshot } from "./store";
import type { CanonicalProduct, Cart, CartItem, MerchantSubCart, Money } from "./types";

const MAX_QUANTITY = 99;

export interface AddItemInput {
  tenantId: string;
  userId: string;
  merchantId: string;
  productId: string;
  variantId: string;
  quantity?: number;
  idempotencyKey?: string;
}

function money(amount: number, currency: string): Money {
  return { amount, currency };
}

function snapshotOf(product: CanonicalProduct): CartItemSnapshot {
  return {
    title: product.title,
    image: product.images[0] ?? null,
    unitPrice: product.verifiedPrice,
    availability: product.availability,
    freshness: product.freshness,
    selectedOptions: product.selectedOptions,
    merchantName: product.merchantName,
    merchantLogo: product.merchantLogo,
    merchantDomain: product.merchantDomain,
    checkoutCapability: product.checkoutCapability,
    digest: product.digest,
    source: product.productSource,
    productUrl: product.productUrl,
  };
}

function itemFromRow(row: CartItemRow): CartItem {
  const snapshot = JSON.parse(row.snapshot_json) as CartItemSnapshot;
  return {
    id: row.id,
    cartId: row.cart_id,
    merchantId: row.merchant_id,
    productId: row.product_id,
    variantId: row.variant_id,
    title: snapshot.title,
    image: snapshot.image,
    quantity: row.quantity,
    unitPrice: money(row.unit_amount, row.currency),
    availability: snapshot.availability,
    freshness: snapshot.freshness,
    selectedOptions: snapshot.selectedOptions,
    addedAt: row.added_at,
    updatedAt: row.updated_at,
  };
}

export class CartService {
  constructor(private readonly store: CommerceStore) {}

  getCart(tenantId: string, userId: string): Cart {
    const cart = this.store.getOrCreateCart(tenantId, userId);
    const rows = this.store.listCartItems(cart.id, tenantId);
    const items = rows.map(itemFromRow);

    const byMerchant = new Map<string, CartItem[]>();
    for (const item of items) {
      const list = byMerchant.get(item.merchantId) ?? [];
      list.push(item);
      byMerchant.set(item.merchantId, list);
    }

    const subCarts: MerchantSubCart[] = [];
    for (const [merchantId, merchantItems] of byMerchant) {
      const merchant = this.store.getMerchant(tenantId, merchantId);
      const snapshot = JSON.parse(rows.find((row) => row.merchant_id === merchantId)!.snapshot_json) as CartItemSnapshot;
      const currencies = new Set(merchantItems.map((item) => item.unitPrice.currency));
      const currency = currencies.size === 1 ? [...currencies][0]! : null;
      const unverified = merchantItems.some((item) => item.freshness !== "LIVE" && item.freshness !== "CACHED");
      const outOfStock = merchantItems.filter((item) => item.availability === "OUT_OF_STOCK");
      const blockers: string[] = [];
      if (!merchant) blockers.push("التاجر غير مسجل في هذا المستأجر");
      if (!currency) blockers.push("عملات مختلطة داخل سلة التاجر نفسه");
      if (unverified) blockers.push("أسعار غير مُتحقَّقة — أعد التحقق قبل الدفع");
      if (outOfStock.length) blockers.push(`${outOfStock.length} منتج غير متوفر`);
      if (!snapshot.checkoutCapability) blockers.push("التاجر لا يعلن قدرة دفع");
      subCarts.push({
        merchantId,
        merchantName: merchant?.name ?? snapshot.merchantName,
        merchantDomain: merchant?.domain ?? snapshot.merchantDomain,
        merchantLogo: merchant?.logo ?? snapshot.merchantLogo,
        currency,
        items: merchantItems,
        subtotal: currency ? money(merchantItems.reduce((total, item) => total + item.unitPrice.amount * item.quantity, 0), currency) : null,
        checkoutCapability: snapshot.checkoutCapability,
        blockers,
      });
    }

    const currencies = new Set(subCarts.map((sub) => sub.currency).filter((value): value is string => Boolean(value)));
    const allVerified = subCarts.length > 0 && subCarts.every((sub) => sub.blockers.length === 0);
    const combinedSubtotal =
      allVerified && currencies.size === 1
        ? money(subCarts.reduce((total, sub) => total + (sub.subtotal?.amount ?? 0), 0), [...currencies][0]!)
        : null;

    return {
      cartId: cart.id,
      tenantId,
      userId,
      subCarts: subCarts.sort((a, b) => a.merchantName.localeCompare(b.merchantName)),
      combinedSubtotal,
      multiMerchant: subCarts.length > 1,
      multiCurrency: currencies.size > 1,
      itemCount: items.reduce((total, item) => total + item.quantity, 0),
      updatedAt: cart.updatedAt,
    };
  }

  addItem(input: AddItemInput): { cart: Cart; item: CartItem; replayed: boolean } {
    const quantity = Math.max(1, Math.min(MAX_QUANTITY, Math.trunc(input.quantity ?? 1)));
    const cart = this.store.getOrCreateCart(input.tenantId, input.userId);
    const product = this.store.getProduct(input.tenantId, input.merchantId, input.productId);
    if (!product) throw new ConnectError("NOT_FOUND", "المنتج غير موجود لهذا التاجر");
    const variant = variantById(product, input.variantId);
    if (!variant) throw new ConnectError("INVALID_REQUEST", "الخيار المحدد غير موجود");
    if (product.freshness === "STALE" || product.freshness === "UNAVAILABLE") {
      throw new ConnectError("CAPABILITY_STALE", "بيانات المنتج قديمة؛ أعد التحقق قبل الإضافة");
    }
    if (variant.availability === "OUT_OF_STOCK") throw new ConnectError("POLICY_BLOCKED", "المنتج غير متوفر");
    const merchant = this.store.getMerchant(input.tenantId, input.merchantId);
    if (!merchant?.declaredCapabilities.includes("cart.update")) {
      throw new ConnectError("POLICY_BLOCKED", "التاجر لا يعلن قدرة تعديل السلة");
    }

    const outcome = this.store.idempotent(input.tenantId, "cart.add", input.idempotencyKey, () => {
      const existing = this.store.findCartItem(cart.id, input.tenantId, input.merchantId, input.productId, input.variantId);
      if (existing) {
        const updated = this.store.incrementCartItem(cart.id, input.tenantId, existing.id, quantity);
        return { itemId: updated?.id ?? existing.id };
      }
      const id = randomUUID();
      const now = new Date().toISOString();
      this.store.insertCartItem(input.tenantId, {
        id,
        cart_id: cart.id,
        merchant_id: input.merchantId,
        product_id: input.productId,
        variant_id: input.variantId,
        quantity,
        unit_amount: variant.price.amount,
        currency: variant.price.currency,
        snapshot_json: JSON.stringify(snapshotOf({ ...product, selectedOptions: variant.options, verifiedPrice: variant.price })),
        added_at: now,
        updated_at: now,
      });
      return { itemId: id };
    });
    this.store.touchCart(cart.id, input.tenantId);
    const row = this.store
      .listCartItems(cart.id, input.tenantId)
      .find((entry) => entry.id === outcome.value.itemId);
    if (!row) throw new ConnectError("PROVIDER_ERROR", "تعذّر قراءة عنصر السلة بعد الإضافة");
    return { cart: this.getCart(input.tenantId, input.userId), item: itemFromRow(row), replayed: outcome.replayed };
  }

  setQuantity(tenantId: string, userId: string, itemId: string, quantity: number): Cart {
    const cart = this.store.getOrCreateCart(tenantId, userId);
    const row = this.store.setCartItemQuantity(cart.id, tenantId, itemId, quantity);
    if (!row) throw new ConnectError("NOT_FOUND", "عنصر السلة غير موجود");
    this.store.touchCart(cart.id, tenantId);
    return this.getCart(tenantId, userId);
  }

  removeItem(tenantId: string, userId: string, itemId: string): Cart {
    const cart = this.store.getOrCreateCart(tenantId, userId);
    if (!this.store.deleteCartItem(cart.id, tenantId, itemId)) throw new ConnectError("NOT_FOUND", "عنصر السلة غير موجود");
    this.store.touchCart(cart.id, tenantId);
    return this.getCart(tenantId, userId);
  }

  /**
   * Re-reads every item from its merchant. A changed price replaces the snapshot only after the
   * server has the provider's new value; a failure marks the item unavailable rather than guessing.
   */
  async revalidate(
    tenantId: string,
    userId: string,
    reader: (merchantId: string, productId: string) => Promise<CanonicalProduct | null>,
  ): Promise<Cart> {
    const cart = this.store.getOrCreateCart(tenantId, userId);
    for (const row of this.store.listCartItems(cart.id, tenantId)) {
      const fresh = await reader(row.merchant_id, row.product_id);
      if (!fresh) {
        const snapshot = JSON.parse(row.snapshot_json) as CartItemSnapshot;
        this.store.replaceCartItemSnapshot(row.id, tenantId, { ...snapshot, freshness: "UNAVAILABLE", availability: "UNKNOWN" }, row.unit_amount, row.currency);
        continue;
      }
      const variant = variantById(fresh, row.variant_id);
      if (!variant) {
        const snapshot = JSON.parse(row.snapshot_json) as CartItemSnapshot;
        this.store.replaceCartItemSnapshot(row.id, tenantId, { ...snapshot, freshness: "STALE", availability: "UNKNOWN" }, row.unit_amount, row.currency);
        continue;
      }
      const snapshot: CartItemSnapshot = {
        ...snapshotOf(fresh),
        unitPrice: variant.price,
        availability: variant.availability,
        selectedOptions: variant.options,
        freshness: "LIVE",
        digest: fresh.digest,
      };
      this.store.replaceCartItemSnapshot(row.id, tenantId, snapshot, variant.price.amount, variant.price.currency);
    }
    this.store.touchCart(cart.id, tenantId);
    return this.getCart(tenantId, userId);
  }
}
