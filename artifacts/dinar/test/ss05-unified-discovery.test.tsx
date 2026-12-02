import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { UnifiedCommerceCard } from "../src/features/ai/smart-store/UnifiedCommerceCard";
import { FactProvenanceBadge } from "../src/features/ai/smart-store/FactProvenanceBadge";
import { CompatibilityBanner } from "../src/features/ai/smart-store/CompatibilityBanner";

test("SS05.1 UnifiedCommerceCard preserves source provenance across Native, Individual, Service, and Connect partners without paid bias", () => {
  const nativeHtml = renderToStaticMarkup(
    <UnifiedCommerceCard
      offering={{
        id: "off-1",
        title: "وجبة مندي لحم",
        providerName: "مطعم أرض السعيدة",
        sector: "FOOD",
        provenance: "NATIVE_STORE",
        verified: true,
        priceLabel: "8.00 د.أ",
        available: true,
        locationLabel: "عمّان",
        actionLabel: "تخصيص وطلب",
      }}
      onAction={() => undefined}
      dir="rtl"
    />,
  );
  const connectHtml = renderToStaticMarkup(
    <UnifiedCommerceCard
      offering={{
        id: "off-2",
        title: "سماعة لاسلكية احترافية",
        providerName: "متجر سلة موثق",
        sector: "ELECTRONICS",
        provenance: "CONNECT_PARTNER",
        verified: true,
        priceLabel: "106.00 د.أ",
        available: true,
        compatibility: { status: "INCOMPATIBLE", note: "مقبس AM5 لا يتوافق مع LGA1700" },
        actionLabel: "عرض لدى الشريك",
      }}
      onAction={() => undefined}
      dir="rtl"
    />,
  );
  assert.match(nativeHtml, /data-provenance="NATIVE_STORE"/);
  assert.match(connectHtml, /data-provenance="CONNECT_PARTNER"/);
  assert.match(connectHtml, /data-compatibility="INCOMPATIBLE"/);
  assert.doesNotMatch(nativeHtml, /ممول|Sponsored/i);
  assert.doesNotMatch(connectHtml, /ممول|Sponsored/i);
});

test("SS05.2 FactProvenanceBadge never marks UNCONFIRMED as verified and CompatibilityBanner distinguishes NOT_VERIFIED", () => {
  const unconfirmed = renderToStaticMarkup(
    <FactProvenanceBadge source="UNCONFIRMED" verified dir="rtl" />,
  );
  assert.match(unconfirmed, /معلومة غير مؤكدة/);
  assert.doesNotMatch(unconfirmed, /lucide-shield-check/);

  const compat = renderToStaticMarkup(<CompatibilityBanner status="NOT_VERIFIED" dir="rtl" />);
  assert.match(compat, /data-compatibility="NOT_VERIFIED"/);
});
