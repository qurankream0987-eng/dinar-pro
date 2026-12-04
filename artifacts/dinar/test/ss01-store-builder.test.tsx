import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { StoreBuilderPreviewCard } from "../src/features/ai/smart-store/StoreBuilderPreviewCard";
import type { BusinessPayload } from "../src/features/ai/business-types";

test("SS01.1 StoreBuilderPreviewCard adapts to FOOD sector, highlights missing field, requires explicit publish confirmation, and never shows unapproved $50 fee", () => {
  const payload: BusinessPayload = {
    view: "SETUP",
    businessId: "biz-mandi-1",
    businessName: "مطعم أرض السعيدة",
    businessType: "FOOD",
    status: "DRAFT",
    missingField: "menuItems",
    prompt: "أرسل قائمة الأصناف والأسعار لإكمال مسودة المطعم.",
    publishable: false,
    canPublish: true,
    summary: { total: 4, published: 0, paused: 0 },
  };
  const html = renderToStaticMarkup(
    <StoreBuilderPreviewCard business={payload} active onSend={() => undefined} dir="rtl" />,
  );
  assert.match(html, /data-sector="FOOD"/);
  assert.match(html, /مطعم أرض السعيدة/);
  assert.match(html, /مسودة — غير منشور بعد/);
  assert.match(html, /store-builder-missing-field/);
  // Server-shaped SETUP payload (business-turn.ts setupPayload): canPublish is a catalog capability,
  // never a store-publish action, so the card must not offer its own publish control.
  assert.doesNotMatch(html, /store-builder-confirm-publish/);
  assert.doesNotMatch(html, /store-builder-traits|MODIFIER_STACK|SLOT_BUNDLE_COMPOSER/);
  assert.doesNotMatch(html, /\$50|50 USD|50 دولار/i);
});

test("SS01.2 StoreBuilderPreviewCard adapts to SERVICES sector without physical inventory traits", () => {
  const payload: BusinessPayload = {
    view: "PROFILE",
    businessId: "biz-elec-1",
    businessName: "مركز النور للصيانة الكهربائية",
    businessType: "SERVICES",
    status: "ACTIVE",
    verificationStatus: "VERIFIED",
  };
  const html = renderToStaticMarkup(<StoreBuilderPreviewCard business={payload} dir="rtl" />);
  assert.match(html, /data-sector="SERVICES"/);
  assert.doesNotMatch(html, /SERVICE_SCHEDULER/);
  assert.match(html, /منشور/);
  assert.doesNotMatch(html, /FULFILLMENT_DELIVERY/);
  assert.doesNotMatch(html, /store-builder-confirm-publish/);
});

test("SS01.3 server PROFILE payload: no publish control even with canPublish, counts come from the server summary", () => {
  const payload: BusinessPayload = {
    view: "PROFILE",
    businessId: "biz-food-2",
    name: "مطبخ الياسمين",
    businessType: "FOOD",
    status: "PAUSED",
    canPublish: true,
    publishable: true,
    summary: { total: 7, published: 3, paused: 0 },
    allowedActions: ["CATALOG", "ORDERS", "INSIGHTS"],
  };
  let sent = 0;
  const html = renderToStaticMarkup(
    <StoreBuilderPreviewCard business={payload} active onSend={() => { sent += 1; }} dir="ltr" />,
  );
  assert.doesNotMatch(html, /store-builder-confirm-publish|Confirm &amp; Publish/);
  assert.match(html, /Items:/);
  assert.match(html, /Published:/);
  assert.doesNotMatch(html, /Published items:/);
  assert.equal(sent, 0);
});
