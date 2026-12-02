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
    allowedActions: ["PUBLISH"],
    summary: { total: 4, published: 0, paused: 0 },
  };
  const html = renderToStaticMarkup(
    <StoreBuilderPreviewCard business={payload} active onSend={() => undefined} dir="rtl" />,
  );
  assert.match(html, /data-sector="FOOD"/);
  assert.match(html, /مطعم أرض السعيدة/);
  assert.match(html, /مسودة — غير منشور بعد/);
  assert.match(html, /store-builder-missing-field/);
  assert.match(html, /store-builder-confirm-publish/);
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
  assert.match(html, /SERVICE_SCHEDULER/);
  assert.match(html, /منشور/);
  assert.doesNotMatch(html, /FULFILLMENT_DELIVERY/);
  assert.doesNotMatch(html, /store-builder-confirm-publish/);
});
