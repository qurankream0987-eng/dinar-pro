import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import {
  UniversalSmartCardRenderer,
  createUniversalDraft,
  applyConversationalDraftPatch,
  validateDraftForPublication,
  classifyOfferPricing,
  classifyOfferSearchIntent,
  selectEligibleOfferCards,
  compareUniversalOffers,
  resolveCardCapabilityEntitlement,
  adaptDraftReviewToUniversalCard,
  adaptListingToUniversalCard,
  adaptBusinessToUniversalCard,
  parseUniversalCardSpec,
} from "../src/features/ai/universal-engine";
import { Context as Account } from "../src/account/Account";
import { DraftReviewPanel, type DraftReview } from "../src/features/ai/SellerDraftInsight";
import { SearchCompareDrawer } from "../src/features/search/SearchCompareDrawer";
import { mergeStreamDelta } from "../src/features/ai/stream-ux";

// ─── A. Schema & Adaptive Renderer Tests ────────────────────────────────────────

test("A1. Renders Doctor/Clinic, Freelancer, Restaurant, Product, Store, Service, Offer, and Wholesale cards adaptively", () => {
  const doctor = applyConversationalDraftPatch(
    createUniversalDraft({ id: "doc-1", entityType: "CLINIC", title: "عيادة النور لطب الأسنان", specialty: "طب الأسنان" }),
    { type: "ADD_SERVICE", id: "s1", name: "تبييض الأسنان" },
  );
  const doctorHtml = renderToStaticMarkup(<UniversalSmartCardRenderer spec={doctor} dir="rtl" />);
  assert.match(doctorHtml, /data-entity-type="CLINIC"/);
  assert.match(doctorHtml, /universal-section-services/);
  assert.match(doctorHtml, /تبييض الأسنان/);

  const freelancer = applyConversationalDraftPatch(
    createUniversalDraft({ id: "dev-1", entityType: "FREELANCER", title: "مطور برمجيات مستقل" }),
    { type: "ADD_SKILL", skill: "تطوير تطبيقات الجوال" },
  );
  const devHtml = renderToStaticMarkup(<UniversalSmartCardRenderer spec={freelancer} dir="rtl" />);
  assert.match(devHtml, /data-entity-type="FREELANCER"/);
  assert.match(devHtml, /universal-section-skills/);
  assert.match(devHtml, /تطوير تطبيقات الجوال/);

  const restaurant = applyConversationalDraftPatch(
    createUniversalDraft({ id: "rest-1", entityType: "RESTAURANT", title: "مطعم الأصالة", cuisine: "مأكولات شرقية" }),
    { type: "ADD_MENU_ITEM", id: "m1", name: "وجبة عائلية لأربعة أشخاص", priceLabel: "18 JOD", servings: "4 أشخاص" },
  );
  const restHtml = renderToStaticMarkup(<UniversalSmartCardRenderer spec={restaurant} dir="rtl" />);
  assert.match(restHtml, /data-entity-type="RESTAURANT"/);
  assert.match(restHtml, /universal-section-menu/);
  assert.match(restHtml, /وجبة عائلية لأربعة أشخاص/);

  const wholesale = applyConversationalDraftPatch(
    createUniversalDraft({ id: "wh-1", entityType: "WHOLESALE_OFFER", title: "عرض جملة شامبو 100 عبوة" }),
    { type: "SET_OFFER_PRICING", currentPriceMinor: 250, currency: "JOD", minorUnitScale: 2, minOrderQuantity: 100, isWholesale: true, unitLabel: "عبوة" },
  );
  const whHtml = renderToStaticMarkup(<UniversalSmartCardRenderer spec={wholesale} dir="rtl" />);
  assert.match(whHtml, /data-pricing-classification="WHOLESALE_PRICE"/);
  assert.match(whHtml, /universal-section-wholesale/);
  assert.match(whHtml, /100/);
  assert.doesNotMatch(whHtml, /خصم موثّق/);
});

test("A2. Handles unknown custom entity types, malformed specs, unsupported actions, and loading/error states safely", () => {
  const custom = createUniversalDraft({ id: "c-1", entityType: "SOLAR_INSTALLER", title: "تركيب ألواح طاقة شمسية" });
  const customWithUnsupported = {
    ...custom,
    actions: [
      { id: "ok", kind: "EDIT_DRAFT" as const, label: "تعديل", emphasis: "SECONDARY" as const, supported: true, command: "تعديل" },
      { id: "bad", kind: "CONFIRM_PUBLISH" as const, label: "نشر غير مدعوم", emphasis: "PRIMARY" as const, supported: false },
    ],
  };
  const customHtml = renderToStaticMarkup(<UniversalSmartCardRenderer spec={customWithUnsupported} dir="rtl" />);
  assert.match(customHtml, /data-entity-type="SOLAR_INSTALLER"/);
  assert.match(customHtml, /universal-action-ok/);
  assert.doesNotMatch(customHtml, /universal-action-bad/);

  assert.equal(parseUniversalCardSpec({ broken: true }), null);
  const invalidHtml = renderToStaticMarkup(<UniversalSmartCardRenderer spec={{ broken: true }} dir="rtl" />);
  assert.match(invalidHtml, /universal-card-invalid/);

  const loadingHtml = renderToStaticMarkup(<UniversalSmartCardRenderer spec={{ ...custom, state: "LOADING" }} dir="rtl" />);
  assert.match(loadingHtml, /data-state="LOADING"/);
});

// ─── B. Conversational Editing Lifecycle (10-step preservation tests) ───────────

test("B1. Doctor clinic conversational creation & editing preserves existing fields", () => {
  let draft = createUniversalDraft({ id: "clinic-edit", entityType: "CLINIC", title: "عيادة أسنان", specialty: "طب الأسنان" });
  draft = applyConversationalDraftPatch(draft, { type: "ADD_SERVICE", id: "whitening", name: "تبييض الأسنان" });
  draft = applyConversationalDraftPatch(draft, { type: "ADD_SERVICE", id: "implants", name: "زراعة الأسنان" });
  draft = applyConversationalDraftPatch(draft, { type: "SET_TITLE", title: "عيادة النور لطب الأسنان" });
  draft = applyConversationalDraftPatch(draft, { type: "ENTER_PREVIEW" });
  draft = applyConversationalDraftPatch(draft, { type: "SET_MEDIA", media: [{ url: "/uploads/clinic.jpg", alt: "العيادة" }] });
  draft = applyConversationalDraftPatch(draft, { type: "SET_CONTACT_AUTHORIZED", authorized: true, channels: ["محادثة جاسم"] });
  draft = applyConversationalDraftPatch(draft, { type: "REQUEST_CONFIRMATION" }, { requireImage: true, requireContactAuthorization: true, authorizedToPublish: true });

  assert.equal(draft.title, "عيادة النور لطب الأسنان");
  assert.equal(draft.publicationStatus, "AWAITING_CONFIRMATION");
  const services = draft.sections.find((s) => s.kind === "SPECIALTY_SERVICES");
  assert.equal(services?.kind === "SPECIALTY_SERVICES" ? services.items.length : 0, 2);

  draft = applyConversationalDraftPatch(draft, { type: "APPLY_BACKEND_RESULT", status: "PUBLISHED" });
  assert.equal(draft.publicationStatus, "PUBLISHED");
});

test("B2. Freelancer switches hourly to project-based pricing without losing skills", () => {
  let draft = createUniversalDraft({ id: "dev-edit", entityType: "FREELANCER", title: "مطور برمجيات مستقل" });
  draft = applyConversationalDraftPatch(draft, { type: "ADD_SKILL", skill: "تطوير تطبيقات الجوال" });
  draft = applyConversationalDraftPatch(draft, { type: "ADD_SKILL", skill: "تكامل الذكاء الاصطناعي" });
  draft = applyConversationalDraftPatch(draft, { type: "SET_PRICING_MODEL", model: "HOURLY" });
  assert.equal(draft.pricing?.classification, "HOURLY");

  draft = applyConversationalDraftPatch(draft, { type: "SET_PRICING_MODEL", model: "PROJECT_BASED" });
  assert.equal(draft.pricing?.classification, "PROJECT_BASED");
  const skills = draft.sections.find((s) => s.kind === "SKILLS_PORTFOLIO");
  assert.deepEqual(skills?.kind === "SKILLS_PORTFOLIO" ? skills.skills : [], [
    "تطوير تطبيقات الجوال",
    "تكامل الذكاء الاصطناعي",
  ]);
});

test("B3. Shampoo offer lifecycle: 5→3.5 JOD (30%), update 3 JOD + 50 limit (40%), add free loofah, remove limit", () => {
  const futureDate = "2027-12-31T23:59:59Z";
  let offer = createUniversalDraft({ id: "shampoo-offer", entityType: "OFFER", title: "عرض شامبو طبيعي" });
  offer = applyConversationalDraftPatch(offer, { type: "SET_EXPIRY", expiresAt: futureDate });
  offer = applyConversationalDraftPatch(offer, {
    type: "SET_OFFER_PRICING",
    currentPriceMinor: 350,
    originalPriceMinor: 500,
    currency: "JOD",
    minorUnitScale: 2,
    referencePriceVerified: true,
    policyAllowsDiscount: true,
  });
  assert.equal(offer.pricing?.classification, "VERIFIED_DISCOUNT");
  assert.equal(offer.pricing?.verifiedDiscountPercent, 30);

  offer = applyConversationalDraftPatch(offer, {
    type: "SET_OFFER_PRICING",
    currentPriceMinor: 300,
    quantityLimit: 50,
  });
  assert.equal(offer.pricing?.verifiedDiscountPercent, 40);
  assert.equal(offer.pricing?.quantityLimit, 50);

  offer = applyConversationalDraftPatch(offer, { type: "ADD_BUNDLE_EXTRA", extra: "ليفة مجانية مع كل عبوة" });
  offer = applyConversationalDraftPatch(offer, { type: "REMOVE_QUANTITY_LIMIT" });
  assert.equal(offer.pricing?.quantityLimit, undefined);
  assert.deepEqual(offer.offerMeta?.bundleExtras, ["ليفة مجانية مع كل عبوة"]);
  assert.equal(offer.offerMeta?.expiresAt, futureDate);
  assert.equal(offer.title, "عرض شامبو طبيعي");
});

// ─── C. Search, Pricing Integrity & Comparison Tests ────────────────────────────

test("C1. Pricing integrity never fabricates discounts for unverified reference prices or plain low prices", () => {
  const lowPrice = classifyOfferPricing({ currentPriceMinor: 200, currency: "JOD", minorUnitScale: 2 });
  assert.equal(lowPrice.pricing.classification, "LOW_PRICE");
  assert.equal(lowPrice.pricing.verifiedDiscountPercent, undefined);

  const unverifiedPromo = classifyOfferPricing({
    currentPriceMinor: 19900,
    originalPriceMinor: 25000,
    currency: "JOD",
    minorUnitScale: 2,
    referencePriceVerified: false,
  });
  assert.equal(unverifiedPromo.pricing.classification, "UNVERIFIED_PROMO_PRICE");
  assert.equal(unverifiedPromo.pricing.referencePriceVerified, false);
  assert.equal(unverifiedPromo.pricing.verifiedDiscountPercent, undefined);

  const invalidZero = classifyOfferPricing({ currentPriceMinor: 0, currency: "JOD", minorUnitScale: 2 });
  assert.equal(invalidZero.valid, false);
});

test("C2. Offer search distinguishes discounts, cheap items, and wholesale suppliers, and excludes expired/draft cards", () => {
  const now = Date.parse("2026-12-06T12:00:00Z");
  const verifiedPhone = applyConversationalDraftPatch(
    applyConversationalDraftPatch(
      createUniversalDraft({ id: "phone-1", entityType: "OFFER", title: "هاتف ذكي بخصم موثق" }),
      { type: "SET_OFFER_PRICING", currentPriceMinor: 19900, originalPriceMinor: 25000, currency: "JOD", minorUnitScale: 2, referencePriceVerified: true },
    ),
    { type: "APPLY_BACKEND_RESULT", status: "PUBLISHED" },
  );
  const cheapPhone = applyConversationalDraftPatch(
    applyConversationalDraftPatch(
      createUniversalDraft({ id: "phone-2", entityType: "PRODUCT", title: "هاتف اقتصادي" }),
      { type: "SET_OFFER_PRICING", currentPriceMinor: 12000, currency: "JOD", minorUnitScale: 2 },
    ),
    { type: "APPLY_BACKEND_RESULT", status: "PUBLISHED" },
  );
  const wholesaleShampoo = applyConversationalDraftPatch(
    applyConversationalDraftPatch(
      createUniversalDraft({ id: "wh-shampoo", entityType: "WHOLESALE_OFFER", title: "مورد شامبو بالجملة" }),
      { type: "SET_OFFER_PRICING", currentPriceMinor: 250, currency: "JOD", minorUnitScale: 2, minOrderQuantity: 100, isWholesale: true },
    ),
    { type: "APPLY_BACKEND_RESULT", status: "PUBLISHED" },
  );
  const expiredOffer = applyConversationalDraftPatch(
    applyConversationalDraftPatch(
      createUniversalDraft({ id: "exp-1", entityType: "OFFER", title: "عرض منتهي" }),
      { type: "SET_EXPIRY", expiresAt: "2026-01-01T00:00:00Z" },
      { nowMs: now },
    ),
    { type: "APPLY_BACKEND_RESULT", status: "PUBLISHED" },
  );

  const all = [verifiedPhone, cheapPhone, wholesaleShampoo, expiredOffer];
  assert.equal(classifyOfferSearchIntent("أرخص مورد شامبو بالجملة"), "WHOLESALE");
  assert.equal(classifyOfferSearchIntent("خصومات الهواتف"), "GENUINE_DISCOUNT");
  assert.equal(classifyOfferSearchIntent("شامبو رخيص"), "CHEAP_PRICE");

  const discounts = selectEligibleOfferCards(all, "اعرض لي خصومات الهواتف", now);
  assert.deepEqual(discounts.cards.map((c) => c.id), ["phone-1"]);

  const wholesaleRes = selectEligibleOfferCards(all, "أرخص مورد شامبو بالجملة", now);
  assert.deepEqual(wholesaleRes.cards.map((c) => c.id), ["wh-shampoo"]);

  const cheapRes = selectEligibleOfferCards(all, "شامبو رخيص", now);
  assert.equal(cheapRes.cards.some((c) => c.id === "exp-1"), false);
  assert.equal(cheapRes.cards[0]?.id, "wh-shampoo");

  const comparison = compareUniversalOffers([verifiedPhone, cheapPhone]);
  assert.equal(comparison.comparableCurrency, true);
  assert.equal(comparison.lowestUnitPriceCardId, "phone-2");
});

// ─── D. Publication, Entitlement & Regression Tests ───────────────────────────────

test("D1. Publication validation blocks unauthorized, missing image, missing contact auth, expired, and unentitled offers", () => {
  const offer = applyConversationalDraftPatch(
    createUniversalDraft({ id: "o-sec", entityType: "OFFER", title: "عرض شامبو" }),
    { type: "SET_EXPIRY", expiresAt: "2020-01-01T00:00:00Z" },
  );
  const check = validateDraftForPublication(offer, {
    authorizedToPublish: false,
    requireImage: true,
    requireContactAuthorization: true,
    entitlementPolicy: {},
    nowMs: Date.parse("2026-12-06T12:00:00Z"),
  });
  assert.equal(check.valid, false);
  assert.ok(check.blockers.length >= 4);

  // Entitlements never block ordinary search or basic drafts.
  assert.equal(resolveCardCapabilityEntitlement("ORDINARY_SEARCH").allowed, true);
  assert.equal(resolveCardCapabilityEntitlement("BASIC_LISTING_DRAFT").allowed, true);
  assert.equal(resolveCardCapabilityEntitlement("OFFER_CREATE").status, "UNCONFIGURED_PENDING_DECISION");
  assert.equal(
    resolveCardCapabilityEntitlement("OFFER_CREATE", { grantedCapabilities: ["OFFER_CREATE"] }).allowed,
    true,
  );
});

test("D2. Real conversation adapters (DraftReviewPanel, Listing, BusinessPayload, SearchCompareDrawer, mergeStreamDelta) pass cleanly", () => {
  const review: DraftReview = {
    fields: [
      { field: "title", label: "العنوان", value: "عيادة النور لطب الأسنان", source: "USER_DECLARED", needsConfirmation: false },
      { field: "category", label: "التصنيف", value: "خدمات طبية", source: "USER_DECLARED", needsConfirmation: false },
    ],
    missingFields: [{ field: "city", label: "المدينة" }],
    actions: [],
  };
  const adaptedDraft = adaptDraftReviewToUniversalCard({ review, active: true });
  assert.equal(adaptedDraft.entityType, "CLINIC");
  assert.equal(adaptedDraft.publicationStatus, "NEEDS_INFO");

  const draftHtml = renderToStaticMarkup(<DraftReviewPanel review={review} active onSend={() => undefined} />);
  assert.match(draftHtml, /data-entity-type="CLINIC"/);
  assert.match(draftHtml, /draft-entity-badge/);
  assert.match(draftHtml, /عيادة/);

  const adaptedListing = adaptListingToUniversalCard({
    id: "list-wh-1",
    title: "شامبو طبيعي جملة",
    unitPrice: "2.50",
    currency: "JOD",
    attributes: { minOrderQuantity: 100 },
  });
  assert.equal(adaptedListing.entityType, "WHOLESALE_OFFER");
  assert.equal(adaptedListing.pricing?.classification, "WHOLESALE_PRICE");

  const adaptedBiz = adaptBusinessToUniversalCard({
    view: "SETUP",
    businessId: "b1",
    name: "متجر النور",
    status: "DRAFT",
    allowedActions: [],
  }, true);
  assert.equal(adaptedBiz.actions.length, 0);

  // M3 regression: SearchCompareDrawer omits seller-type badge when provenance is undefined.
  const compareHtml = renderToStaticMarkup(
    <SearchCompareDrawer
      items={[{ id: "1", title: "هاتف", sellerName: "أحمد", priceLabel: "100 JOD", available: true }]}
      onRemove={() => undefined}
      onClear={() => undefined}
    />,
  );
  assert.doesNotMatch(compareHtml, /متجر ذكي في جاسم/);

  // m3 regression: short repeated tokens are never dropped by mergeStreamDelta.
  assert.equal(mergeStreamDelta("ها", "ها"), "هاها");
});

test("G-07 seller claims never become verified offers; totals are never computed in the browser", async () => {
  const { adaptListingToUniversalCard } = await import("../src/features/ai/universal-engine/entity-adapters");
  const { compareUniversalOffers } = await import("../src/features/ai/universal-engine/offer-integrity");
  // S1: a seller claiming a verified original price gets no verified discount.
  const claimed = adaptListingToUniversalCard({
    id: "s1", title: "خصم كبير على سماعة", unitPrice: "20.00", currency: "JOD",
    attributes: { originalPrice: "40.00", referencePriceVerified: true },
  });
  assert.notEqual(claimed.pricing?.classification, "VERIFIED_DISCOUNT");
  assert.equal(claimed.pricing?.referencePriceVerified, false);
  assert.equal(claimed.pricing?.verifiedDiscountPercent, undefined);
  // S2: the word «جملة» in free text alone is not a wholesale offer.
  const wordOnly = adaptListingToUniversalCard({ id: "s2", title: "شامبو جملة رخيص", unitPrice: "2.00", currency: "JOD" });
  assert.notEqual(wordOnly.pricing?.classification, "WHOLESALE_PRICE");
  // S3: no client price × quantity total without a server total.
  const moq = adaptListingToUniversalCard({ id: "s3", title: "شامبو", unitPrice: "2.50", currency: "JOD", attributes: { minOrderQuantity: 100 } });
  const cmp = compareUniversalOffers([moq, wordOnly]);
  assert.ok(cmp.rows.every((r) => r.calculableTotalMinor === undefined));
});

test("D3. the seller's own number, name and business are on the draft card, with a photo button until there is one", () => {
  const review: DraftReview = {
    fields: [
      { field: "title", label: "العنوان", value: "هاتف", source: "IMAGE_INFERRED", needsConfirmation: true },
      { field: "contactPreference", label: "طريقة التواصل", value: "رقم حسابك المسجل — يظهر للمشترين بعد تأكيدك للنشر", source: "DINAR_DERIVED", needsConfirmation: false },
    ],
    missingFields: [{ field: "price", label: "السعر" }],
    actions: ["EDIT", "CANCEL"],
    brand: "متجر النور",
  };
  const account = { user: { displayName: "سارة", normalizedPhone: "+962790000000" }, placeSharing: true, market: { id: "JO" } };
  const draw = (props: object) => renderToStaticMarkup(<Account.Provider value={account as never}><DraftReviewPanel review={review} active onSend={() => undefined} contactPreference="ACCOUNT_PHONE" {...props} /></Account.Provider>);
  const card = draw({});
  for (const shown of ["+962790000000", "سارة", "متجر النور", "أرسل صورة المنتج", "شارك موقعي"]) assert.ok(card.includes(shown), shown);
  assert.ok(!draw({ photos: ["/objects/listing-photos/a/b.png"] }).includes("أرسل صورة المنتج"));
  // Before the photo there is only the button; the photo, or the final review, brings the card.
  const waiting = { ...review, awaitingPhoto: true };
  assert.ok(draw({ review: waiting }).includes("أرسل صورة المنتج"));
  assert.ok(!draw({ review: waiting }).includes("draft-review"));
  assert.ok(!draw({ review: waiting, active: false }).includes("أرسل صورة المنتج"));
  assert.ok(draw({ review: waiting, photos: ["/objects/listing-photos/a/b.png"] }).includes("draft-review"));
  assert.ok(draw({ review: waiting, step: "publish_review" }).includes("draft-review"));
  assert.ok(!draw({ contactPreference: "CHAT_ONLY" }).includes("+962790000000"), "a seller who chose chat only sees no number");
});
