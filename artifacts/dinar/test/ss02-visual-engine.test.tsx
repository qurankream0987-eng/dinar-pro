import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import {
  DOMAIN_BLUEPRINTS,
  STORE_THEME_PRESETS,
  normalizeStoreSector,
  resolveDomainBlueprint,
  resolveStoreTheme,
} from "../src/features/ai/smart-store/domain-blueprints";
import { StoreThemeScope } from "../src/features/ai/smart-store/StoreThemeScope";
import { SmartStoreHeader } from "../src/features/ai/smart-store/SmartStoreHeader";
import { migrateCardContinuityScope } from "../src/features/ai/surface/card-continuity";

test("SS02.1 Universal DomainBlueprint covers all 6 core sectors + Arabic/English natural-language detection", () => {
  const requiredSectors = ["FOOD", "FASHION", "ELECTRONICS", "FURNITURE", "GROCERY", "SERVICES"] as const;
  for (const sector of requiredSectors) {
    const bp = DOMAIN_BLUEPRINTS[sector];
    assert.ok(bp, `Missing blueprint for ${sector}`);
    assert.ok(bp.traits.length > 0);
    assert.ok(bp.builderFields.length > 0);
  }
  assert.equal(normalizeStoreSector("أريد إنشاء متجر لمطعم مندي"), "FOOD");
  assert.equal(normalizeStoreSector("متجر ملابس وأزياء شتوية"), "FASHION");
  assert.equal(normalizeStoreSector("مركز صيانة كهرباء وتكييف"), "SERVICES");
  assert.equal(normalizeStoreSector("متجر حواسيب وإلكترونيات"), "ELECTRONICS");
  assert.equal(normalizeStoreSector("معرض أثاث ومفروشات"), "FURNITURE");
  assert.equal(normalizeStoreSector("سوبرماركت ومقاضي يومية"), "GROCERY");
  assert.equal(DOMAIN_BLUEPRINTS.SERVICES.usesPhysicalInventory, false);
  assert.equal(DOMAIN_BLUEPRINTS.FOOD.usesPhysicalInventory, true);
});

test("SS02.2 StoreThemeScope adapts per sector and does NOT force blue-and-gold on every store", () => {
  const foodTheme = resolveStoreTheme("FOOD");
  const fashionTheme = resolveStoreTheme("FASHION");
  const servicesTheme = resolveStoreTheme("SERVICES");
  assert.notEqual(foodTheme.id, "NAVY_GOLD");
  assert.notEqual(fashionTheme.id, foodTheme.id);
  assert.notEqual(servicesTheme.id, foodTheme.id);
  assert.equal(resolveStoreTheme("FOOD", "ORGANIC_HOME").id, STORE_THEME_PRESETS.ORGANIC_HOME.id);

  const html = renderToStaticMarkup(
    <StoreThemeScope sector="FOOD" dir="rtl">
      <span>مطعم أرض السعيدة</span>
    </StoreThemeScope>,
  );
  assert.match(html, /data-store-sector="FOOD"/);
  assert.match(html, /data-store-theme="WARM_CRAFT"/);
  assert.match(html, /--store-accent:#B45309/);
});

test("SS02.3 SmartStoreHeader renders store branding, sector, verified badge, and source mode in RTL & LTR", () => {
  const rtlHtml = renderToStaticMarkup(
    <SmartStoreHeader
      storeName="مطعم أرض السعيدة"
      sector="FOOD"
      storeKind="BUSINESS"
      storeMode="SELL_INSIDE_JASSIM"
      verified
      dir="rtl"
    />,
  );
  assert.match(rtlHtml, /مطعم أرض السعيدة/);
  assert.match(rtlHtml, /المطاعم والمقاهي/);
  assert.match(rtlHtml, /موثّق/);
  assert.match(rtlHtml, /داخل JassimAI/);

  const ltrHtml = renderToStaticMarkup(
    <SmartStoreHeader
      storeName="TechZone"
      sector="ELECTRONICS"
      storeKind="BUSINESS"
      storeMode="MERCHANT_SYSTEM"
      verified={false}
      dir="ltr"
    />,
  );
  assert.match(ltrHtml, /Electronics &amp; Computers/);
  assert.match(ltrHtml, /Connected Store/);
  assert.doesNotMatch(ltrHtml, /smart-store-verified-badge/);
});

test("SS02.4 migrateCardContinuityScope transfers hidden card keys from guest scope to authenticated conversationId", () => {
  const store = new Map<string, string>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };
  try {
    store.set("jassim:card-continuity:v1:guest:handoff-1", JSON.stringify(["card:c1", "op:o2"]));
    const moved = migrateCardContinuityScope("guest:handoff-1", "conv-auth-99");
    assert.equal(moved, 2);
    assert.equal(store.get("jassim:card-continuity:v1:guest:handoff-1"), undefined);
    assert.deepEqual(
      JSON.parse(store.get("jassim:card-continuity:v1:conv-auth-99") ?? "[]"),
      ["card:c1", "op:o2"],
    );
    assert.equal(resolveDomainBlueprint("SERVICES").sector, "SERVICES");
  } finally {
    (globalThis as { window?: unknown }).window = prevWindow;
  }
});
