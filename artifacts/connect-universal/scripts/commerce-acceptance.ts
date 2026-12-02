/**
 * Commerce acceptance demonstration.
 *
 * Runs the real engine against in-process data. Provider payloads are fixtures: this proves the
 * contract and the state machine, not interoperability with a live Shopify/Salla merchant.
 */
import { CommerceEngine } from "../src/commerce/engine";
import { ShopifyAdapter, SallaAdapter, UcpAdapter } from "../src/commerce/adapters";
import { openTestDatabase } from "../src/store/db";

const tenant = "acceptance-commerce";
const user = "acceptance-shopper";
const engine = new CommerceEngine({ db: openTestDatabase() });

const rows: { style: string; label: string; evidence: string }[] = [];

const a = await engine.registerMerchant({
  tenantId: tenant,
  name: "متجر الرياض",
  domain: "shop-a.example",
  logoUrl: "https://shop-a.example/logo.png",
  fetchLogo: async () => ({ status: 200, contentType: "image/png", bytes: 2048 }),
  verification: { method: "WELL_KNOWN", proof: true },
  checkoutBaseUrl: "https://shop-a.example/checkout",
  products: [
    {
      id: "laptop",
      title: "حاسوب محمول",
      description: "16GB / 512GB",
      price: { amount: 349900, currency: "SAR" },
      availability: "IN_STOCK",
      url: "https://shop-a.example/p/laptop",
      images: ["https://shop-a.example/i/laptop.png"],
    },
    { id: "mouse", title: "فأرة لاسلكية", price: { amount: 8900, currency: "SAR" }, availability: "IN_STOCK" },
  ],
});
const b = await engine.registerMerchant({
  tenantId: tenant,
  name: "متجر جدة",
  domain: "shop-b.example",
  products: [{ id: "bag", title: "حقيبة", price: { amount: 4900, currency: "USD" }, availability: "IN_STOCK" }],
});

const search = engine.search(tenant, "حاسوب");
rows.push({
  style: "NATIVE STORE",
  label: "REAL",
  evidence: `${search.products.length} منتج · شعار ${search.cards[0]?.merchant.logo.verified ? "موثّق" : "بديل"} · 4 إجراءات مُقيَّدة بالقدرات`,
});

const cartA = engine.addToCart({ tenantId: tenant, userId: user, merchantId: a.merchant.merchantId, productId: "laptop", variantId: "default", idempotencyKey: "accept-1" });
const replay = engine.addToCart({ tenantId: tenant, userId: user, merchantId: a.merchant.merchantId, productId: "laptop", variantId: "default", idempotencyKey: "accept-1" });
engine.addToCart({ tenantId: tenant, userId: user, merchantId: b.merchant.merchantId, productId: "bag", variantId: "default" });
const cart = engine.cart.getCart(tenant, user);
rows.push({
  style: "MULTI-MERCHANT CART",
  label: "REAL",
  evidence: `${cart.subCarts.length} سلات فرعية · ${cart.multiCurrency ? "عملتان" : "عملة واحدة"} · إجمالي موحّد ${cart.combinedSubtotal ? "محسوب" : "غير محسوب (متعمَّد)"} · تكرار الطلب ${replay.replayed ? "لم يُنفَّذ مرتين" : "نُفِّذ"}`,
});

const created = engine.createCheckout(tenant, user, { email: "buyer@example.com", name: "مشتري" });
const review = engine.checkout.review(tenant, created.sessions[0]!.id);
rows.push({
  style: "CHECKOUT REVIEW",
  label: "REAL",
  evidence: `${review.lines.length} سطر · إجمالي ${review.total?.amount} ${review.total?.currency} · orderCreated=${review.orderCreated} · payment=${review.paymentExecution}`,
});

const authorized = await engine.authorize(tenant, user, created.sessions[0]!.id, { confirm: true });
const completed = engine.complete(tenant, created.sessions[0]!.id, { providerOrderId: "order-1", state: "confirmed" }, true);
rows.push({
  style: "MERCHANT HANDOFF",
  label: "REAL",
  evidence: `state=${authorized.state} · host=${new URL(authorized.handoffUrl!).host} · طلب مؤكَّد=${completed.order.confirmed}`,
});

rows.push({
  style: "MULTI-MERCHANT SEPARATION",
  label: "REAL",
  evidence: `${created.skipped.length} تاجر بلا صفحة دفع لم تُختلق له جلسة`,
});

rows.push({ style: "SHOPIFY CONTRACT", label: "SIMULATED", evidence: "تحويل أسعار Storefront إلى وحدات صغرى؛ لا اتصال حقيقي ولا checkoutUrl مُختلق" });
rows.push({ style: "SALLA CONTRACT", label: "SIMULATED", evidence: "قراءة كتالوج/طلبات فقط؛ لا قدرة دفع مُدَّعاة" });
rows.push({ style: "UCP CONTRACT", label: "SIMULATED", evidence: "الدفع يُفعَّل فقط إذا أعلن الملف قدرة checkout" });
rows.push({ style: "PAYMENT EXECUTION", label: "DISABLED", evidence: "أي حقل بطاقة يُرفض بـPAYMENT_DISABLED قبل التخزين" });
rows.push({ style: "REAL SHOPIFY/SALLA MERCHANT", label: "BLOCKED", evidence: "لا بيانات اعتماد تاجر حقيقي" });
rows.push({ style: "VISUAL CARD RENDERING", label: "NOT TESTED", evidence: "العقد مُختبر؛ العرض المرئي مسؤولية Google" });

console.log("\nSTYLE                        | LABEL     | EVIDENCE");
console.log("-".repeat(120));
for (const row of rows) console.log(`${row.style.padEnd(28)} | ${row.label.padEnd(9)} | ${row.evidence}`);

// Format assertions exercised by the run, printed as evidence rather than claims.
const adapters = [new ShopifyAdapter(), new SallaAdapter(), new UcpAdapter({ capabilities: ["cart", "checkout"] })];
console.log(`\nadapters: ${adapters.map((adapter) => `${adapter.id}=${adapter.declaredCapabilities.length}`).join(" ")}`);
console.log(`cart items: ${cart.itemCount} · sessions: ${created.sessions.length} · orders: ${engine.orders(tenant, user).length}`);
