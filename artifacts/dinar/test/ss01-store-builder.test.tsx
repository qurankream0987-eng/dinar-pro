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
    canPublish: true,
    missingField: "city",
    prompt: "في أي مدينة يقع نشاطك؟",
    allowedActions: [],
    summary: { total: 4, published: 0, paused: 0 },
  };
  const html = renderToStaticMarkup(
    <StoreBuilderPreviewCard business={setupPayload} active onSend={() => undefined} dir="rtl" />,
  );
  assert.match(html, /data-sector="FOOD"/);
  assert.match(html, /مطعم أرض السعيدة/);
  assert.match(html, /مسودة — غير منشور بعد/);
  assert.match(html, /store-builder-missing-field/);
  // M1: Must NOT render publish button when server did not list PUBLISH/ACTIVATE/CONFIRM in allowedActions.
  assert.doesNotMatch(html, /store-builder-confirm-publish/);
  // M2: Must NOT render hardcoded internal template trait codes.
  assert.doesNotMatch(html, /MODIFIER_STACK|SLOT_BUNDLE_COMPOSER|SERVICE_SCHEDULER/);
  assert.doesNotMatch(html, /\$50|50 USD|50 دولار/i);
});

test("SS01.2 StoreBuilderPreviewCard renders publish/activate action only when explicitly authorized by server allowedActions", () => {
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
  assert.match(html, /store-builder-confirm-publish/);
  assert.match(html, /store-builder-server-review-lines/);
  assert.match(html, /Total items:/);
  assert.match(html, /Published items:/);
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
  assert.match(html, /منشور/);
  assert.doesNotMatch(html, /FULFILLMENT_DELIVERY|SERVICE_SCHEDULER/);
  assert.doesNotMatch(html, /store-builder-confirm-publish/);
});
