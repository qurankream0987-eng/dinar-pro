/**
 * G2 Browser Verification (7 Smart Cards + Product Options UI — color, size, multi-select,
 * quantity, unavailable option disabled, server-authoritative re-quote, 390px & 1440px, RTL & LTR).
 */
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const baseUrl = process.env.BASE_URL || "http://127.0.0.1:5179";
const chromiumPath =
  process.env.CHROMIUM_PATH ||
  process.env.DINAR_CHROMIUM ||
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";

const outDir = path.resolve(process.cwd(), "../../docs/g2-smart-cards-options/screenshots");
mkdirSync(outDir, { recursive: true });

const pw = await import(
  pathToFileURL(path.resolve(process.cwd(), "node_modules/@playwright/test/index.mjs")).href
);

const browser = await pw.chromium.launch({ executablePath: chromiumPath, headless: true });
const results = [];

try {
  for (const dir of ["rtl", "ltr"]) {
    for (const [label, width, height] of [
      ["390", 390, 844],
      ["1440", 1440, 900],
    ]) {
      const ctx = await browser.newContext({
        viewport: { width, height },
        locale: dir === "rtl" ? "ar" : "en",
      });
      const page = await ctx.newPage();
      page.on("pageerror", (e) => console.error("PAGEERROR", e.message));

      await page.route(/fonts\.(googleapis|gstatic)\.com/u, (r) => r.fulfill({ status: 200, body: "" }));
      let quoteRequests = 0;
      await page.route("**/api/g2-preview-quote", async (r) => {
        quoteRequests += 1;
        const body = r.request().postDataJSON();
        const isLtr = body.dir === "ltr";
        const cur = isLtr ? "KWD" : "د.ك";
        const unit = body.size === "xl" ? 17.5 : 15;
        const baseTotal = unit * body.quantity;
        const add = body.giftWrap ? 1 : 0;
        const total = (baseTotal + add).toFixed(3);
        const lines = [
          {
            label: isLtr ? `Item (${body.size.toUpperCase()}) × ${body.quantity}` : `المنتج (${body.size.toUpperCase()}) × ${body.quantity}`,
            amountLabel: `${baseTotal.toFixed(3)} ${cur}`,
          },
          ...(body.giftWrap
            ? [{ label: isLtr ? "Gift wrap" : "تغليف هدية", amountLabel: `1.000 ${cur}` }]
            : []),
        ];
        return r.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ totalLabel: `${total} ${cur}`, final: true, lines }),
        });
      });
      await page.route("**/api/**", (r) => {
        if (r.request().url().includes("/api/g2-preview-quote")) return r.fallback();
        const url = r.request().url();
        if (/\/api\/markets(\?|$)/u.test(url)) {
          return r.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify([{ id: "market-kw", countryCode: "KW", countryNameAr: "الكويت", countryNameEn: "Kuwait", currencyCode: "KWD", currencySymbolAr: "د.ك", minorUnitScale: 3, unitPriceMinor: 1000, isActive: true, status: "ACTIVE", fulfilmentMethods: ["PICKUP", "DELIVERY"], paymentMethods: ["CASH_DIRECT"], restrictedCategories: [] }]),
          });
        }
        if (/\/api\/(conversations|ai\/conversations|listings|categories)/u.test(url)) {
          return r.fulfill({ status: 200, contentType: "application/json", body: "[]" });
        }
        return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ user: null, cards: [] }) });
      });

      await page.goto(`${baseUrl}/dev/smart-store?g2=1&dir=${dir}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.waitForSelector('[data-testid="g2-harness"]', { timeout: 60_000 });
      await page.waitForTimeout(350);

      // 1. Check horizontal overflow & all 7 card types rendered
      const overflow = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
      }));
      assert.ok(overflow.sw <= overflow.cw, `Overflow in ${dir}@${label}: ${overflow.sw} > ${overflow.cw}`);

      for (const tid of [
        "smart-options-card",
        "smart-product-card",
        "smart-store-summary-card",
        "smart-comparison-card",
        "smart-action-card",
        "smart-status-card",
        "smart-result-card",
      ]) {
        assert.equal(await page.locator(`[data-testid="${tid}"]`).count(), 1, `Missing card ${tid}`);
      }

      // 2. Verify unavailable option is disabled
      const unavailableOpt = page.locator('[data-testid="smart-options-card-opt-color-gold"]');
      assert.equal(await unavailableOpt.isDisabled(), true, "Unavailable color option must be disabled");

      // 3. Select XL size + Gift wrap + Quantity 2 -> verify server quote updates total to 36.000
      await page.locator('[data-testid="smart-options-card-opt-size-xl"]').click();
      await page.locator('[data-testid="smart-options-card-opt-addons-gift"]').click();
      await page.locator('[data-testid="smart-options-card-qty-inc"]').click();
      await page.waitForFunction(
        () => (document.querySelector('[data-testid="smart-options-card-total"]')?.textContent ?? "").includes("36.000"),
        null,
        { timeout: 10_000 },
      );
      assert.ok(quoteRequests >= 3, `Expected server re-quote calls, got ${quoteRequests}`);

      // Capture screenshot with updated server quote and all 7 smart cards
      const shotPath = path.join(outDir, `g2-${dir}-${label}.png`);
      await page.screenshot({ path: shotPath, fullPage: true });

      results.push({
        dir,
        viewport: label,
        overflow: false,
        all7CardsPresent: true,
        unavailableDisabled: true,
        serverRequoteTotal: "36.000",
        quoteRequests,
        screenshot: shotPath,
      });

      await ctx.close();
    }
  }
} finally {
  await browser.close();
}

console.log("G2_BROWSER_VERIFICATION_PASS", JSON.stringify(results, null, 2));
