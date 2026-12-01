/**
 * G4 Browser Verification (Deal Card #11 + Agreement Card #12) across 320px, 390px, and 1440px
 * in BOTH RTL and LTR (6 runs).
 *
 * Verifies:
 * - Zero horizontal overflow (`scrollWidth <= clientWidth`).
 * - Deal card timeline, parties summary, and canonical action dispatch (`موافق`).
 * - Agreement card structured sections, version diff panel (`v2` vs `v1`), collapsible long legal text,
 *   and explicit consent checkbox gating before accept button becomes enabled.
 * - Captures screenshots in `docs/g4-deal-agreement-cards/screenshots/`.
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

const outDir = path.resolve(process.cwd(), "../../docs/g4-deal-agreement-cards/screenshots");
mkdirSync(outDir, { recursive: true });

const pw = await import(
  pathToFileURL(path.resolve(process.cwd(), "node_modules/@playwright/test/index.mjs")).href
);

const browser = await pw.chromium.launch({ executablePath: chromiumPath, headless: true });
const results = [];

try {
  for (const dir of ["rtl", "ltr"]) {
    for (const [width, height] of [
      [320, 740],
      [390, 844],
      [1440, 900],
    ]) {
      const ctx = await browser.newContext({
        viewport: { width, height },
        locale: dir === "rtl" ? "ar" : "en",
      });
      const page = await ctx.newPage();
      page.on("pageerror", (e) => console.error("PAGEERROR", e.message));

      await page.route(/fonts\.(googleapis|gstatic)\.com/u, (r) => r.fulfill({ status: 200, body: "" }));
      await page.route("**/api/**", (r) => {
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

      await page.goto(`${baseUrl}/dev/smart-store?g4=1&dir=${dir}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.waitForSelector('[data-testid="g4-harness"]', { timeout: 60_000 });
      await page.waitForTimeout(250);

      // 1. Check horizontal overflow
      const overflow = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        cw: document.documentElement.clientWidth,
      }));
      assert.ok(overflow.sw <= overflow.cw, `Overflow at ${dir}@${width}: ${overflow.sw} > ${overflow.cw}`);

      // 2. Verify Deal Card timeline, parties, and proposal accept dispatch
      assert.equal(await page.locator('[data-testid="deal-stages-timeline"]').count(), 1);
      assert.equal(await page.locator('[data-testid="deal-parties-summary"]').count(), 1);
      await page.locator('[data-testid="deal-card-panel"] button:has-text("موافق")').click();
      assert.equal(await page.locator('[data-testid="g4-last-cmd"]').innerText(), "موافق");

      // 3. Verify Agreement version diff & collapsible long text toggle
      assert.equal(await page.locator('[data-testid="agreement-version-diff-v2"]').count(), 1);
      const v2Toggle = page.locator('[data-testid="agreement-card-v2"] [data-testid="agreement-long-text-toggle"]');
      assert.equal(await v2Toggle.getAttribute("aria-expanded"), "false");
      await v2Toggle.click();
      assert.equal(await v2Toggle.getAttribute("aria-expanded"), "true");
      assert.equal(await page.locator('[data-testid="agreement-card-v2"] [data-testid="agreement-long-text-body"]').count(), 1);

      // 4. Verify explicit consent checkbox gates accept button
      const acceptBtn = page.locator('[data-testid="agreement-card-v2"] button:has-text("تسجيل قبول النسخة 2")');
      assert.equal(await acceptBtn.isDisabled(), true, "Accept button must be disabled before explicit consent");

      const shotPath = path.join(outDir, `g4-${dir}-${width}.png`);
      await page.screenshot({ path: shotPath, fullPage: true });

      await page.locator('[data-testid="agreement-card-v2"] input[type="checkbox"]').check();
      assert.equal(await acceptBtn.isDisabled(), false, "Accept button must enable after explicit consent");
      await acceptBtn.click();
      const v2Status = await page.locator('[data-testid="agreement-status-v2"]').innerText();
      assert.ok(v2Status.includes("متفق عليها ومقبولة"));

      results.push({
        dir,
        width,
        overflow: false,
        dealStagesAndAction: "PASS",
        agreementDiffAndToggle: "PASS",
        explicitConsentGate: "PASS",
        screenshot: shotPath,
      });

      await ctx.close();
    }
  }
} finally {
  await browser.close();
}

console.log("G4_BROWSER_VERIFICATION_PASS", JSON.stringify(results, null, 2));
