/**
 * Commerce persistence. Every query carries `tenant_id`; a row from another tenant is reported as
 * missing, never as forbidden. Catalogue snapshots are stored so a cart or order can be reviewed
 * exactly as it was agreed, even after the merchant changes a price.
 */
import { randomUUID } from "node:crypto";
import type { Db } from "../store/db";
import type {
  CanonicalProduct,
  CartItem,
  CheckoutSession,
  MerchantIdentity,
  Money,
  OrderRecord,
} from "./types";

interface MerchantRow {
  id: string;
  tenant_id: string;
  name: string;
  domain: string;
  logo_json: string;
  verified: number;
  verification_method: string;
  source: string;
  capabilities_json: string;
}

interface ProductRow {
  product_json: string;
}

interface CartRow {
  id: string;
  updated_at: string;
}

export interface CartItemRow {
  id: string;
  cart_id: string;
  merchant_id: string;
  product_id: string;
  variant_id: string;
  quantity: number;
  unit_amount: number;
  currency: string;
  snapshot_json: string;
  added_at: string;
  updated_at: string;
}

interface CheckoutRow {
  session_json: string;
}

interface OrderRow {
  order_json: string;
}

export interface CartItemSnapshot {
  title: string;
  image: string | null;
  unitPrice: Money;
  availability: CartItem["availability"];
  freshness: CartItem["freshness"];
  selectedOptions: Record<string, string>;
  merchantName: string;
  merchantLogo: MerchantIdentity["logo"];
  merchantDomain: string;
  checkoutCapability: CanonicalProduct["checkoutCapability"];
  digest: string;
  source: CanonicalProduct["productSource"];
  productUrl: string | null;
}

export class CommerceStore {
  constructor(readonly db: Db) {}

  // ── merchants ───────────────────────────────────────────────────────────────────────────────
  upsertMerchant(merchant: MerchantIdentity): void {
    this.db
      .prepare(
        `INSERT INTO commerce_merchants (id, tenant_id, name, domain, logo_json, verified, verification_method, source, capabilities_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, domain=excluded.domain, logo_json=excluded.logo_json,
           verified=excluded.verified, verification_method=excluded.verification_method,
           capabilities_json=excluded.capabilities_json`,
      )
      .run(
        merchant.merchantId,
        merchant.tenantId,
        merchant.name,
        merchant.domain,
        JSON.stringify(merchant.logo),
        merchant.verified ? 1 : 0,
        merchant.verificationMethod,
        merchant.source,
        JSON.stringify(merchant.declaredCapabilities),
        new Date().toISOString(),
      );
  }

  getMerchant(tenantId: string, merchantId: string): MerchantIdentity | null {
    const row = this.db
      .prepare("SELECT * FROM commerce_merchants WHERE tenant_id = ? AND id = ?")
      .get(tenantId, merchantId) as MerchantRow | null;
    if (!row) return null;
    return {
      merchantId: row.id,
      tenantId: row.tenant_id,
      name: row.name,
      domain: row.domain,
      logo: JSON.parse(row.logo_json) as MerchantIdentity["logo"],
      verified: row.verified === 1,
      verificationMethod: row.verification_method as MerchantIdentity["verificationMethod"],
      source: row.source as MerchantIdentity["source"],
      declaredCapabilities: JSON.parse(row.capabilities_json) as MerchantIdentity["declaredCapabilities"],
    };
  }

  listMerchants(tenantId: string): MerchantIdentity[] {
    const rows = this.db
      .prepare("SELECT * FROM commerce_merchants WHERE tenant_id = ? ORDER BY name")
      .all(tenantId) as MerchantRow[];
    return rows.map((row) => ({
      merchantId: row.id,
      tenantId: row.tenant_id,
      name: row.name,
      domain: row.domain,
      logo: JSON.parse(row.logo_json) as MerchantIdentity["logo"],
      verified: row.verified === 1,
      verificationMethod: row.verification_method as MerchantIdentity["verificationMethod"],
      source: row.source as MerchantIdentity["source"],
      declaredCapabilities: JSON.parse(row.capabilities_json) as MerchantIdentity["declaredCapabilities"],
    }));
  }

  // ── products ────────────────────────────────────────────────────────────────────────────────
  upsertProduct(tenantId: string, product: CanonicalProduct): void {
    this.db
      .prepare(
        `INSERT INTO commerce_products (tenant_id, merchant_id, product_id, product_json, digest, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(tenant_id, merchant_id, product_id) DO UPDATE SET
           product_json=excluded.product_json, digest=excluded.digest, updated_at=excluded.updated_at`,
      )
      .run(tenantId, product.merchantId, product.productId, JSON.stringify(product), product.digest, new Date().toISOString());
  }

  getProduct(tenantId: string, merchantId: string, productId: string): CanonicalProduct | null {
    const row = this.db
      .prepare("SELECT product_json FROM commerce_products WHERE tenant_id = ? AND merchant_id = ? AND product_id = ?")
      .get(tenantId, merchantId, productId) as ProductRow | null;
    return row ? (JSON.parse(row.product_json) as CanonicalProduct) : null;
  }

  listProducts(tenantId: string, merchantId?: string): CanonicalProduct[] {
    const rows = merchantId
      ? (this.db
          .prepare("SELECT product_json FROM commerce_products WHERE tenant_id = ? AND merchant_id = ? ORDER BY product_id")
          .all(tenantId, merchantId) as ProductRow[])
      : (this.db
          .prepare("SELECT product_json FROM commerce_products WHERE tenant_id = ? ORDER BY merchant_id, product_id")
          .all(tenantId) as ProductRow[]);
    return rows.map((row) => JSON.parse(row.product_json) as CanonicalProduct);
  }

  // ── cart ────────────────────────────────────────────────────────────────────────────────────
  getOrCreateCart(tenantId: string, userId: string): { id: string; updatedAt: string } {
    const existing = this.db
      .prepare("SELECT id, updated_at FROM commerce_carts WHERE tenant_id = ? AND user_id = ?")
      .get(tenantId, userId) as CartRow | null;
    if (existing) return { id: existing.id, updatedAt: existing.updated_at };
    const id = randomUUID();
    const now = new Date().toISOString();
    this.db
      .prepare("INSERT INTO commerce_carts (id, tenant_id, user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
      .run(id, tenantId, userId, now, now);
    return { id, updatedAt: now };
  }

  touchCart(cartId: string, tenantId: string): void {
    this.db
      .prepare("UPDATE commerce_carts SET updated_at = ? WHERE id = ? AND tenant_id = ?")
      .run(new Date().toISOString(), cartId, tenantId);
  }

  listCartItems(cartId: string, tenantId: string): CartItemRow[] {
    return this.db
      .prepare("SELECT * FROM commerce_cart_items WHERE cart_id = ? AND tenant_id = ? ORDER BY added_at, id")
      .all(cartId, tenantId) as CartItemRow[];
  }

  findCartItem(cartId: string, tenantId: string, merchantId: string, productId: string, variantId: string): CartItemRow | null {
    return this.db
      .prepare(
        "SELECT * FROM commerce_cart_items WHERE cart_id = ? AND tenant_id = ? AND merchant_id = ? AND product_id = ? AND variant_id = ?",
      )
      .get(cartId, tenantId, merchantId, productId, variantId) as CartItemRow | null;
  }

  insertCartItem(tenantId: string, row: CartItemRow): void {
    this.db
      .prepare(
        `INSERT INTO commerce_cart_items (id, cart_id, tenant_id, merchant_id, product_id, variant_id, quantity, unit_amount, currency, snapshot_json, added_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.cart_id,
        tenantId,
        row.merchant_id,
        row.product_id,
        row.variant_id,
        row.quantity,
        row.unit_amount,
        row.currency,
        row.snapshot_json,
        row.added_at,
        row.updated_at,
      );
  }

  incrementCartItem(cartId: string, tenantId: string, itemId: string, delta: number): CartItemRow | null {
    this.db
      .prepare(
        "UPDATE commerce_cart_items SET quantity = MAX(1, MIN(99, quantity + ?)), updated_at = ? WHERE id = ? AND cart_id = ? AND tenant_id = ?",
      )
      .run(delta, new Date().toISOString(), itemId, cartId, tenantId);
    return this.db
      .prepare("SELECT * FROM commerce_cart_items WHERE id = ? AND cart_id = ? AND tenant_id = ?")
      .get(itemId, cartId, tenantId) as CartItemRow | null;
  }

  setCartItemQuantity(cartId: string, tenantId: string, itemId: string, quantity: number): CartItemRow | null {
    this.db
      .prepare("UPDATE commerce_cart_items SET quantity = ?, updated_at = ? WHERE id = ? AND cart_id = ? AND tenant_id = ?")
      .run(Math.max(1, Math.min(99, quantity)), new Date().toISOString(), itemId, cartId, tenantId);
    return this.db
      .prepare("SELECT * FROM commerce_cart_items WHERE id = ? AND cart_id = ? AND tenant_id = ?")
      .get(itemId, cartId, tenantId) as CartItemRow | null;
  }

  deleteCartItem(cartId: string, tenantId: string, itemId: string): boolean {
    const result = this.db
      .prepare("DELETE FROM commerce_cart_items WHERE id = ? AND cart_id = ? AND tenant_id = ?")
      .run(itemId, cartId, tenantId);
    return result.changes > 0;
  }

  replaceCartItemSnapshot(itemId: string, tenantId: string, snapshot: CartItemSnapshot, unitAmount: number, currency: string): void {
    this.db
      .prepare(
        "UPDATE commerce_cart_items SET snapshot_json = ?, unit_amount = ?, currency = ?, updated_at = ? WHERE id = ? AND tenant_id = ?",
      )
      .run(JSON.stringify(snapshot), unitAmount, currency, new Date().toISOString(), itemId, tenantId);
  }

  // ── checkout ───────────────────────────────────────────────────────────────────────────────
  insertCheckout(session: CheckoutSession): void {
    this.db
      .prepare(
        `INSERT INTO commerce_checkouts (id, tenant_id, user_id, cart_id, merchant_id, state, session_json, created_at, updated_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        session.id,
        session.tenantId,
        session.userId,
        session.cartId,
        session.merchantId,
        session.state,
        JSON.stringify(session),
        session.createdAt,
        session.updatedAt,
        session.expiresAt,
      );
  }

  updateCheckout(session: CheckoutSession): void {
    this.db
      .prepare("UPDATE commerce_checkouts SET state = ?, session_json = ?, updated_at = ? WHERE id = ? AND tenant_id = ?")
      .run(session.state, JSON.stringify(session), session.updatedAt, session.id, session.tenantId);
  }

  getCheckout(tenantId: string, id: string): CheckoutSession | null {
    const row = this.db
      .prepare("SELECT session_json FROM commerce_checkouts WHERE tenant_id = ? AND id = ?")
      .get(tenantId, id) as CheckoutRow | null;
    return row ? (JSON.parse(row.session_json) as CheckoutSession) : null;
  }

  listCheckouts(tenantId: string, cartId: string): CheckoutSession[] {
    const rows = this.db
      .prepare("SELECT session_json FROM commerce_checkouts WHERE tenant_id = ? AND cart_id = ? ORDER BY created_at")
      .all(tenantId, cartId) as CheckoutRow[];
    return rows.map((row) => JSON.parse(row.session_json) as CheckoutSession);
  }

  // ── orders ─────────────────────────────────────────────────────────────────────────────────
  insertOrder(order: OrderRecord): void {
    this.db
      .prepare(
        `INSERT INTO commerce_orders (id, tenant_id, user_id, merchant_id, checkout_id, provider_order_id, confirmed, state, order_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        order.id,
        order.tenantId,
        order.userId,
        order.merchantId,
        order.checkoutSessionId,
        order.providerOrderId,
        order.confirmed ? 1 : 0,
        order.state,
        JSON.stringify(order),
        order.updatedAt,
        order.updatedAt,
      );
  }

  updateOrder(order: OrderRecord): void {
    this.db
      .prepare("UPDATE commerce_orders SET state = ?, confirmed = ?, order_json = ?, updated_at = ? WHERE id = ? AND tenant_id = ?")
      .run(order.state, order.confirmed ? 1 : 0, JSON.stringify(order), order.updatedAt, order.id, order.tenantId);
  }

  getOrder(tenantId: string, id: string): OrderRecord | null {
    const row = this.db
      .prepare("SELECT order_json FROM commerce_orders WHERE tenant_id = ? AND id = ?")
      .get(tenantId, id) as OrderRow | null;
    return row ? (JSON.parse(row.order_json) as OrderRecord) : null;
  }

  getOrderByCheckout(tenantId: string, checkoutId: string): OrderRecord | null {
    const row = this.db
      .prepare("SELECT order_json FROM commerce_orders WHERE tenant_id = ? AND checkout_id = ?")
      .get(tenantId, checkoutId) as OrderRow | null;
    return row ? (JSON.parse(row.order_json) as OrderRecord) : null;
  }

  listOrders(tenantId: string, userId?: string): OrderRecord[] {
    const rows = userId
      ? (this.db
          .prepare("SELECT order_json FROM commerce_orders WHERE tenant_id = ? AND user_id = ? ORDER BY created_at DESC")
          .all(tenantId, userId) as OrderRow[])
      : (this.db.prepare("SELECT order_json FROM commerce_orders WHERE tenant_id = ? ORDER BY created_at DESC").all(tenantId) as OrderRow[]);
    return rows.map((row) => JSON.parse(row.order_json) as OrderRecord);
  }

  // ── idempotency ────────────────────────────────────────────────────────────────────────────
  idempotent<T>(tenantId: string, operation: string, key: string | undefined, run: () => T): { value: T; replayed: boolean } {
    if (!key) return { value: run(), replayed: false };
    const existing = this.db
      .prepare("SELECT result_json FROM commerce_idempotency WHERE tenant_id = ? AND operation = ? AND key = ?")
      .get(tenantId, operation, key) as { result_json: string } | null;
    if (existing) return { value: JSON.parse(existing.result_json) as T, replayed: true };
    const value = run();
    this.db
      .prepare("INSERT INTO commerce_idempotency (tenant_id, key, operation, result_json, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(tenantId, key, operation, JSON.stringify(value), new Date().toISOString());
    return { value, replayed: false };
  }
}
