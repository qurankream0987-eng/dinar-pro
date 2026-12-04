/**
 * G-UX-06 review follow-up: the store builder card and the search compare drawer at the
 * 10 required widths × RTL/LTR (20 checks), rendered from server-shaped payloads with the
 * production CSS bundle (run `vite build` first).
 *
 * Run from artifacts/dinar:
 *   DINAR_CHROMIUM=<chromium> ../../scripts/node_modules/.bin/tsx --tsconfig test/tsconfig.surfaces.json \
 *     test/g-ux-06-cards-viewport-browser.tsx
 */
import React from "react";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { renderToStaticMarkup } from "react-dom/server";
import { StoreBuilderPreviewCard } from "../src/features/ai/smart-store/StoreBuilderPreviewCard";
import { SearchCompareDrawer, type ComparableSearchItem } from "../src/features/search/SearchCompareDrawer";
import type { BusinessPayload } from "../src/features/ai/business-types";

const rootDir = process.cwd();
const req = createRequire(path.join(rootDir, "package.json"));
const { chromium } = req("@playwright/test");

const VIEWPORTS_10 = [320, 360, 375, 390, 414, 768, 1024, 1280, 1440, 1920];
const assetsDir = path.join(rootDir, "dist/public/assets");
const cssFile = fs.readdirSync(assetsDir).find((name) => /^index-.*\.css$/.test(name));
assert.ok(cssFile, "run vite build first: dist/public/assets/index-*.css is missing");
const css = fs.readFileSync(path.join(assetsDir, cssFile!), "utf8");

// Shapes follow business-turn.ts setupPayload / PROFILE output.
const setup: BusinessPayload = {
  view: "SETUP",
  businessId: "biz-setup-1",
  name: "مطعم أرض السعيدة للمندي والمشاوي العربية الأصيلة",
  businessType: "FOOD",
  businessTypeLabel: "مطعم",
  status: "DRAFT",
  publishable: false,
  canPublish: true,
  missingField: "area",
  prompt: "في أي مدينة أو منطقة يخدم نشاطك؟ اكتب اسمًا عامًا فقط، لا عنوانًا دقيقًا.",
};
const profile: BusinessPayload = {
  view: "PROFILE",
  businessId: "biz-profile-1",
  name: "Al-Noor Electrical Maintenance Center",
  description: "صيانة كهربائية منزلية وتجارية في عمّان والزرقاء",
  businessType: "SERVICES",
  status: "SUSPENDED",
  canPublish: true,
  publishable: true,
  verificationStatus: "VERIFIED",
  summary: { total: 128, published: 97, paused: 4 },
  allowedActions: ["CATALOG", "ORDERS", "INSIGHTS"],
};
const compareItems: ComparableSearchItem[] = [
  { id: "o1", title: "سماعة رأس لاسلكية بخاصية عزل الضوضاء النشط وبطارية 40 ساعة", sellerName: "متجر النور للإلكترونيات", priceLabel: "45.000 JOD", city: "عمّان", available: true },
  { id: "o2", title: "Professional Studio Monitor Headphones", sellerName: "بائع", priceLabel: "حسب الاتفاق", available: false },
  { id: "o3", title: "سماعة أذن", sellerName: "Sound House", provenance: "STORE_SYSTEM", priceLabel: "12.500 JOD", city: "إربد", available: true },
  { id: "o4", title: "سماعة ألعاب RGB", sellerName: "متجر الألعاب", priceLabel: "1,250.000 JOD", city: "الزرقاء", available: true },
];

function pageHtml(dir: "rtl" | "ltr"): string {
  const noop = () => undefined;
  const body = renderToStaticMarkup(
    <main id="main" className="mx-auto w-full max-w-3xl space-y-4 px-3 py-4">
      <section data-check="store-setup"><StoreBuilderPreviewCard business={setup} active onSend={noop} dir={dir} /></section>
      <section data-check="store-profile"><StoreBuilderPreviewCard business={profile} active onSend={noop} dir={dir} /></section>
      <section data-check="search-compare"><SearchCompareDrawer items={compareItems} dir={dir} onRemove={noop} onClear={noop} onAskJassim={noop} /></section>
    </main>,
  );
  return `<!doctype html><html dir="${dir}" lang="${dir === "rtl" ? "ar" : "en"}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${css}</style></head><body class="bg-background text-foreground">${body}</body></html>`;
}

const executablePath = process.env.DINAR_CHROMIUM || undefined;
const browser = await chromium.launch({ executablePath, headless: true });
const failures: string[] = [];
const pageErrors: string[] = [];
let checks = 0;
try {
  for (const dir of ["rtl", "ltr"] as const) {
    const html = pageHtml(dir);
    // No publish control and no template trait codes anywhere (M1/M2), no assumed source badge (M3).
    assert.doesNotMatch(html, /store-builder-confirm-publish|MODIFIER_STACK|SLOT_BUNDLE_COMPOSER|SERVICE_SCHEDULER/);
    assert.equal((html.match(/data-provenance=/g) ?? []).length, 1, "only the item whose source was stated is badged");
    for (const width of VIEWPORTS_10) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      page.on("pageerror", (error: Error) => pageErrors.push(`${dir}@${width}: ${error.message}`));
      await page.setContent(html, { waitUntil: "load" });
      const result = await page.evaluate(() => {
        const doc = document.documentElement;
        const overflowX = doc.scrollWidth > doc.clientWidth + 1;
        const outside: string[] = [];
        for (const section of Array.from(document.querySelectorAll<HTMLElement>("[data-check]"))) {
          if (section.offsetHeight < 40) outside.push(`${section.dataset.check}:empty`);
          for (const el of Array.from(section.querySelectorAll<HTMLElement>("*"))) {
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) continue;
            if (r.left < -1 || r.right > window.innerWidth + 1) {
              outside.push(`${section.dataset.check}:${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}`);
              break;
            }
          }
        }
        const smallTargets = Array.from(document.querySelectorAll<HTMLElement>("[data-check] button"))
          .filter((b) => b.getBoundingClientRect().height > 0 && b.getBoundingClientRect().height < 24)
          .map((b) => b.getAttribute("aria-label") ?? b.textContent?.trim() ?? "button");
        return { overflowX, outside, smallTargets };
      });
      checks += 1;
      if (result.overflowX) failures.push(`${dir}@${width}: page overflows horizontally`);
      for (const item of result.outside) failures.push(`${dir}@${width}: element outside viewport ${item}`);
      for (const item of result.smallTargets) failures.push(`${dir}@${width}: target under 24px ${item}`);
      await page.close();
    }
  }
} finally {
  await browser.close();
}

console.log(JSON.stringify({ suite: "G_UX_06_CARDS_VIEWPORT", checks, failures, pageErrors }, null, 2));
assert.equal(checks, 20);
assert.deepEqual(failures, []);
assert.deepEqual(pageErrors, []);
console.log("G_UX_06_CARDS_VIEWPORT_PASS");
