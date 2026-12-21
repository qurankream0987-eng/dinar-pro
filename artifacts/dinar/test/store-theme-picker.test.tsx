/**
 * PR-10: the store's saved theme paints its builder card and its smart cards; the picker lists
 * the server's seven presets and sends the owner's choice back as words.
 */
import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { StoreBuilderPreviewCard } from "../src/features/ai/smart-store/StoreBuilderPreviewCard";
import { SmartStoreCardView } from "../src/features/ai/smart-store/SmartStoreCardView";
import { STORE_THEME_PRESETS } from "../src/features/ai/smart-store/domain-blueprints";
import { normalizeBusiness } from "../src/features/ai/business-types";
import type { SmartStoreCard } from "@workspace/api-zod/smart-store-card";

const options = Object.values(STORE_THEME_PRESETS).map((preset) => ({ id: preset.id, label: preset.labelAr }));

test("PR10.1 the builder card uses the saved theme and lists the seven presets", () => {
  const html = renderToStaticMarkup(
    <StoreBuilderPreviewCard
      business={{ view: "PROFILE", businessId: "b1", name: "متجر النسيم", businessType: "SHOP", status: "ACTIVE", themeId: "TECH_SLATE", themeOptions: options }}
      active
      onSend={() => undefined}
    />,
  );
  assert.match(html, /data-store-theme="TECH_SLATE"/);
  assert.equal((html.match(/data-testid="store-theme-option"/g) ?? []).length, 7);
  assert.match(html, /data-theme="TECH_SLATE"[^>]*aria-pressed="true"/);
  const plain = renderToStaticMarkup(<StoreBuilderPreviewCard business={{ view: "PROFILE", businessId: "b1", name: "متجر النسيم", businessType: "SHOP", themeId: "NOT_A_THEME" }} />);
  assert.doesNotMatch(plain, /data-store-theme="NOT_A_THEME"/, "an unknown theme falls back to the sector theme");
  assert.doesNotMatch(plain, /store-theme-option/);
});

test("PR10.2 a smart card carries its store's theme", () => {
  const card: SmartStoreCard = {
    cardId: "c1",
    revision: 1,
    vertical: "GENERAL",
    store: { name: "متجر الواحة", kind: "BUSINESS", sponsored: false, verified: true, mode: "SELL_INSIDE_JASSIM", themeId: "ORGANIC_HOME" },
    sections: [],
    primaryAction: { kind: "ADD_TO_CART", label: "إضافة إلى السلة" },
    status: "READY",
  };
  assert.match(renderToStaticMarkup(<SmartStoreCardView card={card} />), /data-store-theme="ORGANIC_HOME"/);
});

test("PR10.3 a business payload with malformed theme choices is dropped", () => {
  assert.equal(normalizeBusiness({ view: "PROFILE", themeOptions: [{ id: 3 }] }, "BUSINESS_PROFILE"), null);
  assert.ok(normalizeBusiness({ view: "PROFILE", themeOptions: options }, "BUSINESS_PROFILE"));
});
