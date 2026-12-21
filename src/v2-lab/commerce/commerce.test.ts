import test from "node:test";
import assert from "node:assert/strict";
import {
  GUEST_CART_TTL_MS,
  IMPRESSION_MIN_VISIBLE_MS,
  MAX_IMPRESSIONS_PER_AD_PER_DAY,
  MAX_PROMO_SLIDES,
  MAX_SUGGESTIONS_PER_REPLY,
  RESUME_IDLE_MS,
  ROTATE_INTERVAL_MS,
  addToCart,
  applySellerOrderAction,
  buildWhySentenceAr,
  checkoutCart,
  createCarouselState,
  createCart,
  createImpressionLedger,
  createInterestProfile,
  detectSensitiveTopic,
  disableInterestCategory,
  evaluateImpression,
  filterEligibleSlides,
  getCartTotals,
  getDailyImpressionCount,
  getSellerOrderStatusLabelAr,
  getSmartSuggestion,
  getSmartSuggestionsForReply,
  goToSlide,
  groupCartBySeller,
  inferGeneralInterest,
  isAdCapped,
  isAddToCartSpeech,
  isCartExpired,
  isSellerOrdersQuery,
  matchInterestAd,
  parseSellerOrdersFollowup,
  pauseCarouselOnTouch,
  promoteGuestCartToRegistered,
  pruneExpiredCart,
  recordInterestFromMessage,
  removeFromCart,
  summarizeSellerOrders,
  tickCarousel,
  updateCartQuantity,
  updateVisibility,
  utcDayKey,
} from "./index.ts";
import type { CatalogProduct, CoActivityGraph, InterestAdCandidate, PromoSlide, SellerOrder } from "./types.ts";

const T0 = Date.UTC(2026, 11, 21, 10, 0, 0);

// ── 1. CART ──────────────────────────────────────────────────────────────────
test("cart: speech detection for Arabic add-to-cart phrases", () => {
  assert.equal(isAddToCartSpeech("أضف هذا للسلة"), true);
  assert.equal(isAddToCartSpeech("ضيف الثاني للعربة"), true);
  assert.equal(isAddToCartSpeech("حط الأول بالسلة"), true);
  assert.equal(isAddToCartSpeech("مرحبا جاسم"), false);
});

test("cart: multi-seller grouping, quantity updates, remove, and totals", () => {
  let cart = createCart("u1", "REGISTERED", T0);
  assert.equal(cart.expiresAt, undefined);

  cart = addToCart(cart, { productId: "p1", sellerId: "s1", sellerName: "متجر النخبة", title: "شامبو", unitPrice: 5, currency: "KWD", quantity: 1 }, T0);
  cart = addToCart(cart, { productId: "p1", sellerId: "s1", sellerName: "متجر النخبة", title: "شامبو", unitPrice: 5, currency: "KWD", quantity: 2 }, T0 + 100);
  cart = addToCart(cart, { productId: "p2", sellerId: "s2", sellerName: "بيت القطن", title: "منشفة", unitPrice: 7.5, currency: "KWD", quantity: 1 }, T0 + 200);

  const groups = groupCartBySeller(cart);
  assert.equal(groups.length, 2);
  assert.equal(groups[0].subtotal, 15);
  assert.equal(groups[1].subtotal, 7.5);

  const totals = getCartTotals(cart);
  assert.equal(totals.totalItems, 4);
  assert.equal(totals.sellerCount, 2);
  assert.equal(totals.totalsByCurrency.KWD, 22.5);

  cart = updateCartQuantity(cart, "p1", 2, T0 + 300);
  assert.equal(getCartTotals(cart).totalItems, 3);

  cart = removeFromCart(cart, "p2", T0 + 400);
  assert.equal(groupCartBySeller(cart).length, 1);

  const checked = checkoutCart(cart, T0 + 500);
  assert.equal(checked.ok, true);
  assert.equal(checked.threads.length, 1);
  assert.equal(checked.threads[0].paymentMethod, "CASH_ON_DELIVERY");
  assert.equal(checked.threads[0].agreementCard.paymentLabelAr, "الدفع عند الاستلام");
  assert.equal(checked.remainingCart.items.length, 0);

  const emptyCheckout = checkoutCart(checked.remainingCart, T0 + 600);
  assert.equal(emptyCheckout.ok, false);
  assert.equal(emptyCheckout.reason, "EMPTY_CART");
});

test("cart: guest 24h TTL expiry, pruning, and promotion to registered", () => {
  let guest = createCart("g1", "GUEST", T0);
  assert.equal(guest.expiresAt, T0 + GUEST_CART_TTL_MS);
  guest = addToCart(guest, { productId: "p1", sellerId: "s1", sellerName: "س", title: "منتج", unitPrice: 10, currency: "JOD", quantity: 1 }, T0);

  assert.equal(isCartExpired(guest, T0 + GUEST_CART_TTL_MS - 1), false);
  assert.equal(isCartExpired(guest, T0 + GUEST_CART_TTL_MS), true);

  const promoted = promoteGuestCartToRegistered(guest, "u9", T0 + 1000);
  assert.equal(promoted.userTier, "REGISTERED");
  assert.equal(promoted.expiresAt, undefined);
  assert.equal(promoted.items.length, 1);

  const expiredCheckout = checkoutCart(guest, T0 + GUEST_CART_TTL_MS + 10);
  assert.equal(expiredCheckout.ok, false);
  assert.equal(expiredCheckout.reason, "CART_EXPIRED");

  const pruned = pruneExpiredCart(guest, T0 + GUEST_CART_TTL_MS + 10);
  assert.equal(pruned.items.length, 0);
});

// ── 2. SELLER ORDERS ─────────────────────────────────────────────────────────
test("seller orders: speech queries, follow-up filters, summary, and quick actions", () => {
  assert.equal(isSellerOrdersQuery("جاسم ما الطلبات التي وصلتني؟"), true);
  assert.equal(isSellerOrdersQuery("شو الطلبات عندي اليوم"), true);
  assert.equal(isSellerOrdersQuery("أبي سيارة كامري"), false);

  const orders: SellerOrder[] = [
    { orderId: "o1", productId: "p1", productTitle: "قهوة عربية", buyerId: "b1", buyerName: "أحمد", status: "NEW", amount: 12, currency: "KWD", createdAt: T0, updatedAt: T0 },
    { orderId: "o2", productId: "p2", productTitle: "مطحنة بن", buyerId: "b2", buyerName: "سارة", status: "AWAITING_REPLY", amount: 25, currency: "KWD", createdAt: T0 - 86_400_000, updatedAt: T0 - 86_400_000 },
    { orderId: "o3", productId: "p3", productTitle: "دلة قهوة", buyerId: "b3", buyerName: "فهد", status: "AGREED", amount: 18, currency: "KWD", createdAt: T0 - 1000, updatedAt: T0 - 1000 },
    { orderId: "o4", productId: "p4", productTitle: "فناجين", buyerId: "b4", buyerName: "نور", status: "CLOSED", amount: 9, currency: "KWD", createdAt: T0 - 2000, updatedAt: T0 - 2000 },
  ];

  const all = summarizeSellerOrders(orders, { nowMs: T0 });
  assert.equal(all.total, 4);
  assert.deepEqual(all.counts, { NEW: 1, AWAITING_REPLY: 1, AGREED: 1, CLOSED: 1 });

  const todayFilter = parseSellerOrdersFollowup("طلبات اليوم فقط", T0);
  assert.ok(todayFilter?.todayOnly);
  const todaySummary = summarizeSellerOrders(orders, todayFilter!);
  assert.equal(todaySummary.orders.length, 3);

  assert.equal(parseSellerOrdersFollowup("الجديدة فقط", T0)?.status, "NEW");
  assert.equal(parseSellerOrdersFollowup("اللي تنتظر ردي", T0)?.status, "AWAITING_REPLY");
  assert.equal(parseSellerOrdersFollowup("المتفق عليها", T0)?.status, "AGREED");
  assert.equal(parseSellerOrdersFollowup("المغلقة فقط", T0)?.status, "CLOSED");
  assert.equal(parseSellerOrdersFollowup("مرحبا", T0), null);
  assert.equal(parseSellerOrdersFollowup("", T0), null);

  assert.equal(applySellerOrderAction(orders[0], "REPLY", T0 + 100, "متوفر اليوم").status, "AWAITING_REPLY");
  assert.equal(applySellerOrderAction(orders[0], "CONFIRM", T0 + 100).status, "AGREED");
  assert.equal(applySellerOrderAction(orders[0], "DECLINE", T0 + 100).status, "CLOSED");
  assert.equal(applySellerOrderAction(orders[3], "CONFIRM", T0 + 100).status, "CLOSED");

  assert.equal(getSellerOrderStatusLabelAr("NEW"), "جديد");
  assert.equal(getSellerOrderStatusLabelAr("AWAITING_REPLY"), "بانتظار رد");
  assert.equal(getSellerOrderStatusLabelAr("AGREED"), "تم الاتفاق");
  assert.equal(getSellerOrderStatusLabelAr("CLOSED"), "مغلق");
});

// ── 3. PROMO CAROUSEL ────────────────────────────────────────────────────────
test("promo carousel: max 3 slides, 6s rotation, 10s pause-resume, reduced motion", () => {
  const slides: PromoSlide[] = [
    { adId: "a1", titleAr: "إعلان 1", ctaLabelAr: "اعرض", sponsoredLabelAr: "ممول" },
    { adId: "a2", titleAr: "إعلان 2", ctaLabelAr: "اعرض", sponsoredLabelAr: "ممول" },
    { adId: "a3", titleAr: "إعلان 3", ctaLabelAr: "اعرض", sponsoredLabelAr: "ممول" },
    { adId: "a4", titleAr: "إعلان 4", ctaLabelAr: "اعرض", sponsoredLabelAr: "ممول" },
  ];

  let st = createCarouselState(slides, { nowMs: T0 });
  assert.equal(st.slides.length, MAX_PROMO_SLIDES);

  st = tickCarousel(st, T0 + ROTATE_INTERVAL_MS - 1);
  assert.equal(st.activeIndex, 0);

  st = tickCarousel(st, T0 + ROTATE_INTERVAL_MS);
  assert.equal(st.activeIndex, 1);

  st = pauseCarouselOnTouch(st, T0 + ROTATE_INTERVAL_MS + 500);
  assert.equal(st.paused, true);
  st = tickCarousel(st, T0 + ROTATE_INTERVAL_MS + 500 + RESUME_IDLE_MS - 1);
  assert.equal(st.activeIndex, 1);
  st = tickCarousel(st, T0 + ROTATE_INTERVAL_MS + 500 + RESUME_IDLE_MS);
  assert.equal(st.paused, false);
  assert.equal(st.activeIndex, 2);

  st = goToSlide(st, -1, T0 + 20_000);
  assert.equal(st.activeIndex, 2);

  const reduced = createCarouselState(slides, { reducedMotion: true, nowMs: T0 });
  assert.equal(tickCarousel(reduced, T0 + 60_000).activeIndex, 0);
  assert.equal(goToSlide(createCarouselState([]), 0, T0).slides.length, 0);
});

test("promo carousel: viewability (1s + >=50%) and daily cap (max 3/day)", () => {
  const slides: PromoSlide[] = [{ adId: "a1", titleAr: "إعلان", ctaLabelAr: "اطلب", sponsoredLabelAr: "ممول" }];
  let st = createCarouselState(slides, { nowMs: T0 });
  let ledger = createImpressionLedger();

  // Below 50% -> never counted
  st = updateVisibility(st, 0.4, T0);
  let res = evaluateImpression(st, ledger, "u1", T0 + 2000);
  assert.equal(res.counted, false);
  assert.equal(res.reason, "BELOW_50_PERCENT");

  // >= 50% but under 1s -> not counted
  st = updateVisibility(st, 0.6, T0);
  res = evaluateImpression(st, ledger, "u1", T0 + IMPRESSION_MIN_VISIBLE_MS - 1);
  assert.equal(res.counted, false);
  assert.equal(res.reason, "UNDER_1_SECOND");

  // Count 3 impressions in the same UTC day, then 4th is capped
  for (let i = 0; i < MAX_IMPRESSIONS_PER_AD_PER_DAY; i++) {
    st = updateVisibility(res.state, 0.8, T0 + i * 5000);
    res = evaluateImpression(st, res.ledger, "u1", T0 + i * 5000 + IMPRESSION_MIN_VISIBLE_MS);
    assert.equal(res.counted, true);
  }
  ledger = res.ledger;
  assert.equal(getDailyImpressionCount(ledger, "u1", "a1", T0), 3);
  assert.equal(isAdCapped(ledger, "u1", "a1", T0), true);
  assert.equal(filterEligibleSlides(slides, ledger, "u1", T0).length, 0);
  assert.equal(utcDayKey(T0), "2026-12-21");

  st = updateVisibility(res.state, 0.8, T0 + 20_000);
  const capped = evaluateImpression(st, ledger, "u1", T0 + 22_000);
  assert.equal(capped.counted, false);
  assert.equal(capped.reason, "DAILY_CAP_REACHED");
  assert.equal(evaluateImpression(createCarouselState([]), ledger, "u1", T0).reason, "NO_ACTIVE_SLIDE");
});

// ── 4. INTEREST-BASED ADS ────────────────────────────────────────────────────
test("interest ads: infers general category, serves sponsored ad with why + opt-out, never stores text", () => {
  const candidates: InterestAdCandidate[] = [
    { adId: "food-1", category: "food", titleAr: "مطعم الديوانية", ctaLabelAr: "اطلب الآن", isNearby: true, distanceKm: 1.2, sponsored: true },
    { adId: "sport-1", category: "sports", titleAr: "نادي القمة", ctaLabelAr: "اشترك", sponsored: true },
  ];

  let profile = createInterestProfile("u1");
  profile = recordInterestFromMessage(profile, "جائع أبي أكل قريب", T0);
  assert.equal(profile.entries.food?.score, 1);
  // Privacy invariant: raw conversation text must never appear in serialized profile
  assert.equal(JSON.stringify(profile).includes("جائع"), false);

  const matched = matchInterestAd(profile, "جائع", candidates);
  assert.equal(matched.blockedBySensitiveTopic, false);
  assert.equal(matched.inferredCategory, "food");
  assert.equal(matched.headlineAr, "قد يعجبك هذا المطعم");
  assert.equal(matched.sponsoredLabelAr, "ممول");
  assert.ok(matched.whyTextAr?.includes("المطاعم والطعام"));
  assert.equal(matched.optOutCategory, "food");

  // Disable food interest -> no longer matches food ad
  profile = disableInterestCategory(profile, "food", T0 + 100);
  profile = recordInterestFromMessage(profile, "أبي مطعم برجر", T0 + 200);
  assert.equal(profile.entries.food?.score, 1);
  assert.equal(matchInterestAd(profile, "جائع", candidates).ad, undefined);

  // Fallback to highest-scoring active category on neutral message
  profile = recordInterestFromMessage(profile, "أبحث عن نادي رياضي", T0 + 300);
  assert.equal(matchInterestAd(profile, "مرحبا", candidates).inferredCategory, "sports");
  assert.ok(buildWhySentenceAr("sports").includes("الرياضة"));
});

test("interest ads: hard ban on health, religion, politics, finances, legal, adult, crisis", () => {
  const candidates: InterestAdCandidate[] = [
    { adId: "food-1", category: "food", titleAr: "مطعم", ctaLabelAr: "اطلب", isNearby: true, sponsored: true },
  ];
  const samples = [
    ["أحتاج دواء للسكري وموعد طبيب", "health"],
    ["ما حكم الصلاة في السفر؟", "religion"],
    ["أخبار الانتخابات والحكومة", "politics"],
    ["أبحث عن قرض بنكي لتمويل ديون", "finances"],
    ["أحتاج محامي لقضية طلاق", "legal"],
    ["محتوى للبالغين", "adult"],
    ["حالة وفاة وعزاء", "personal_crisis"],
  ] as const;

  for (const [text, topic] of samples) {
    assert.equal(detectSensitiveTopic(text), topic, `expected ${topic} for "${text}"`);
    assert.equal(inferGeneralInterest(text).blockedBySensitiveTopic, true);
    const res = matchInterestAd(createInterestProfile("u1"), text, candidates);
    assert.equal(res.blockedBySensitiveTopic, true);
    assert.equal(res.ad, undefined);
  }
  assert.equal(detectSensitiveTopic(""), null);
});

// ── 5. SMART SUGGESTIONS ─────────────────────────────────────────────────────
test("smart suggestions: shampoo -> towel, co-purchase > co-view > complementary, paid labelled, max 1", () => {
  const catalog: CatalogProduct[] = [
    { productId: "sh1", titleAr: "شامبو طبيعي", category: "shampoo", price: 4, currency: "KWD" },
    { productId: "tw1", titleAr: "منشفة قطنية", category: "towel", price: 6, currency: "KWD" },
    { productId: "tw2", titleAr: "منشفة فاخرة", category: "towel", price: 9, currency: "KWD", paid: true },
    { productId: "cn1", titleAr: "بلسم شعر", category: "conditioner", price: 4.5, currency: "KWD" },
  ];

  const graph: CoActivityGraph = {
    coPurchase: { sh1: ["tw2"] },
    coView: { sh1: ["cn1"] },
    complementaryCategories: { shampoo: ["towel", "conditioner"] },
  };

  const one = getSmartSuggestion(catalog[0], catalog, graph);
  assert.ok(one);
  assert.equal(one.product.productId, "tw2");
  assert.equal(one.source, "CO_PURCHASE");
  assert.equal(one.paid, true);
  assert.equal(one.sponsoredLabelAr, "ممول");

  const list = getSmartSuggestionsForReply(catalog[0], catalog, graph);
  assert.equal(list.length, MAX_SUGGESTIONS_PER_REPLY);

  // Exclude tw2 -> falls back to CO_VIEW (cn1)
  const fallback = getSmartSuggestion(catalog[0], catalog, graph, ["tw2"]);
  assert.equal(fallback?.product.productId, "cn1");
  assert.equal(fallback?.source, "CO_VIEW");
  assert.equal(fallback?.sponsoredLabelAr, undefined);

  // Empty graph -> complementary category fallback (shampoo -> towel)
  const compOnly = getSmartSuggestion(catalog[0], catalog, {
    coPurchase: {},
    coView: {},
    complementaryCategories: {},
  });
  assert.equal(compOnly?.source, "COMPLEMENTARY_CATEGORY");
  assert.ok(compOnly?.product.category === "towel");

  // No matching candidates -> null
  assert.equal(getSmartSuggestion(catalog[0], [catalog[0]], graph), null);
});
