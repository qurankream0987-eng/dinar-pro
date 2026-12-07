import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { StoreBuilderPreviewCard } from "../src/features/ai/smart-store/StoreBuilderPreviewCard";
import type { BusinessPayload } from "../src/features/ai/business-types";

test("SS01.1 StoreBuilderPreviewCard renders server-sourced SETUP view without fabricating publish action or hardcoded traits", () => {
  // Real server shape for BUSINESS_SETUP (business-turn.ts:169): no PUBLISH in allowedActions even if canPublish were true.
  const setupPayload: BusinessPayload = {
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
    <StoreBuilderPreviewCard business={setupPayload} active onSend={() => undefined} dir="rtl" />,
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

test("SS01.2 PROFILE_REVIEW shows the server review lines; activation stays with the composed surface's server action, never a card-local button", () => {
  const reviewPayload: BusinessPayload = {
    view: "PROFILE_REVIEW",
    businessId: "biz-mandi-1",
    businessName: "مطعم أرض السعيدة",
    businessType: "FOOD",
    status: "DRAFT",
    reviewLines: ["الاسم: مطعم أرض السعيدة", "النوع: مطعم"],
    allowedActions: ["ACTIVATE", "CANCEL"],
    summary: { total: 4, published: 2, paused: 0 },
  };
  const html = renderToStaticMarkup(
    <StoreBuilderPreviewCard business={reviewPayload} active onSend={() => undefined} dir="ltr" />,
  );
  assert.doesNotMatch(html, /store-builder-confirm-publish/);
  assert.match(html, /store-builder-server-review-lines/);
  assert.match(html, /الاسم: مطعم أرض السعيدة/);
  assert.match(html, /Items:/);
  assert.match(html, /Published:/);
});

test("SS01.3 StoreBuilderPreviewCard renders ACTIVE PROFILE view without publish button or fabricated checklists", () => {
  const payload: BusinessPayload = {
    view: "PROFILE",
    businessId: "biz-elec-1",
    businessName: "مركز النور للصيانة الكهربائية",
    businessType: "SERVICES",
    status: "ACTIVE",
    verificationStatus: "VERIFIED",
    allowedActions: ["CATALOG", "ORDERS", "INSIGHTS"],
  };
  const html = renderToStaticMarkup(<StoreBuilderPreviewCard business={payload} dir="rtl" />);
  assert.match(html, /data-sector="SERVICES"/);
  assert.doesNotMatch(html, /SERVICE_SCHEDULER/);
  assert.match(html, /data-status="ACTIVE"/);
  assert.match(html, /نشط/);
  assert.doesNotMatch(html, /مسودة — غير منشور/);
  assert.doesNotMatch(html, /FULFILLMENT_DELIVERY/);
  assert.doesNotMatch(html, /store-builder-confirm-publish/);
});

test("SS01.3 server PROFILE payload: no publish control even with canPublish, counts come from the server summary", () => {
  const payload: BusinessPayload = {
    view: "PROFILE",
    businessId: "biz-food-2",
    name: "مطبخ الياسمين",
    businessType: "FOOD",
    status: "SUSPENDED",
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
  assert.match(html, /data-status="SUSPENDED"/);
  assert.match(html, /Suspended/);
  assert.doesNotMatch(html, /Draft/);
  // PROFILE carries no drafts list, so no drafts count is shown (never a default zero).
  assert.doesNotMatch(html, /Saved drafts/);
  assert.equal(sent, 0);
});

test("SS01.4 unknown status shows no badge; drafts count appears only when the server sends drafts", () => {
  const unknown = renderToStaticMarkup(
    <StoreBuilderPreviewCard business={{ view: "PROFILE", businessId: "b", name: "x", status: "SOMETHING_NEW" }} dir="rtl" />,
  );
  assert.doesNotMatch(unknown, /store-builder-status-badge/);
  assert.doesNotMatch(unknown, /المسودات المحفوظة/);
  const withDrafts = renderToStaticMarkup(
    <StoreBuilderPreviewCard
      business={{ view: "SETUP", businessId: "b", status: "DRAFT", drafts: [] } as unknown as BusinessPayload}
      dir="rtl"
    />,
  );
  assert.match(withDrafts, /مسودة — غير منشور بعد/);
  assert.match(withDrafts, /المسودات المحفوظة/);
});
