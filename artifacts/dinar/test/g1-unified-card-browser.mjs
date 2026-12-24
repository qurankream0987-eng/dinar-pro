/**
 * G1 Browser Verification (390px & 1440px, RTL & LTR, Hide/Restore Continuity,
 * Zero Duplicate Operations, Untrusted Model-Text Suppression, and Screenshots).
 *
 * Requires a running Vite dev server (e.g. BASE_URL=http://127.0.0.1:5179) and CHROMIUM_PATH.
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

const outDir = path.resolve(process.cwd(), "../../docs/g1-unified-card-shell/screenshots");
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

      // Stub fonts & APIs so zero outbound network calls happen
      page.on("pageerror", (e) => console.error("PAGEERROR", e.message));
      await page.route(/fonts\.(googleapis|gstatic)\.com/u, (r) => r.fulfill({ status: 200, body: "" }));
      let apiWritesDuringContinuity = 0;
      await page.route("**/api/**", (r) => {
        if (r.request().method() !== "GET") apiWritesDuringContinuity += 1;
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
        return r.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ user: null, cards: [], conversations: [], listings: [] }),
        });
      });

      await page.goto(`${baseUrl}/dev/smart-store?g1=1&dir=${dir}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await page.waitForSelector('[data-testid="g1-harness"]', { timeout: 60_000 });
      await page.waitForTimeout(400);

      // 1. Check horizontal overflow & direction
      const layout = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        harnessDir: document.querySelector('[data-testid="g1-harness"]')?.getAttribute("data-dir"),
      }));
      assert.ok(
        layout.scrollWidth <= layout.clientWidth,
        `Horizontal overflow in ${dir}@${label}: scrollWidth=${layout.scrollWidth} > clientWidth=${layout.clientWidth}`,
      );
      assert.equal(layout.harnessDir, dir);

      // 2. Check Summary / Details toggle
      const detailsToggle = page.locator('[data-testid="unified-card-details-toggle"]').first();
      assert.equal(await detailsToggle.getAttribute("aria-expanded"), "false");
      await detailsToggle.click();
      assert.equal(await detailsToggle.getAttribute("aria-expanded"), "true");
      assert.equal(await page.locator('[data-testid="unified-card-details"]').count(), 1);

      // 3. Check Untrusted model-text jassim-card suppression while prose remains visible
      const untrustedSection = page.locator('[data-testid="g1-untrusted-text-section"]');
      const untrustedText = await untrustedSection.innerText();
      assert.ok(
        dir === "ltr"
          ? untrustedText.includes("Trusted assistant answer stays visible")
          : untrustedText.includes("تبقى الإجابة النصية الموثوقة ظاهرة"),
        "Trusted prose must remain visible",
      );
      assert.equal(await page.locator('[data-testid="live-chat-universal-card"]').count(), 0);
      // The block stays plain code (the reply hides nothing), never a card with a price or a button.
      assert.equal(await untrustedSection.locator('[data-testid="unified-card"], [data-testid^="card-"]').count(), 0, "model text must not become a card");
      assert.ok(await untrustedSection.locator("code, pre").filter({ hasText: "Untrusted Fake Card" }).count(), "shown as plain code");

      // Capture full expanded screenshot in RTL/LTR at 390px and 1440px
      const shotPath = path.join(outDir, `g1-${dir}-${label}.png`);
      await page.screenshot({ path: shotPath, fullPage: true });

      // 4. Test Hide -> Server State Update -> Restore Continuity (zero duplicate actions/requests)
      // Execute explicit action ONCE before hiding
      await page.locator('[data-testid="g1-exec-action"]').click();
      assert.equal(
        await page.locator('[data-testid="g1-op-tracker"]').getAttribute("data-exec-count"),
        "1",
      );

      // Reset API write counter before hide/restore cycle
      apiWritesDuringContinuity = 0;

      // Hide card
      await page.locator('[data-testid="card-continuity-hide"]').click();
      await page.waitForSelector('[data-testid="card-continuity-collapsed"]');
      assert.equal(await page.locator('[data-testid="g1-continuity-card"]:visible').count(), 0);

      // Verify operation data is NOT deleted when card is hidden
      assert.equal(
        await page.locator('[data-testid="g1-op-tracker"]').getAttribute("data-exec-count"),
        "1",
      );

      // Simulate authoritative server state advancing while card is hidden (PENDING_REVIEW -> CONFIRMED)
      await page.locator('[data-testid="g1-simulate-server-update"]').click();
      const collapsedStatus = await page.locator('[data-testid="card-continuity-status"]').innerText();
      assert.ok(
        dir === "ltr" ? collapsedStatus.includes("Confirmed") : collapsedStatus.includes("مؤكدة"),
        `Collapsed pill must reflect latest status, got: ${collapsedStatus}`,
      );

      // Restore card
      await page.locator('[data-testid="card-continuity-restore"]').click();
      await page.waitForSelector('[data-testid="g1-continuity-card"]:visible');

      // Verify latest state is shown AND zero duplicate actions or API writes occurred
      const restoredCardText = await page.locator('[data-testid="g1-continuity-card"]').innerText();
      assert.ok(
        dir === "ltr"
          ? restoredCardText.includes("Confirmed by server.")
          : restoredCardText.includes("تم التأكيد من الخادم."),
        "Restored card must show latest authoritative state",
      );
      assert.equal(
        await page.locator('[data-testid="g1-op-tracker"]').getAttribute("data-exec-count"),
        "1",
        "Restoring card must NEVER re-execute operation",
      );
      assert.equal(apiWritesDuringContinuity, 0, "Hide/restore must trigger ZERO API writes");

      results.push({
        dir,
        viewport: label,
        overflow: false,
        detailsToggle: "PASS",
        untrustedSuppressed: "PASS",
        hideRestoreLatestState: "PASS",
        duplicateOps: 0,
        apiWritesOnContinuity: 0,
        screenshot: shotPath,
      });

      await ctx.close();
    }
  }
} finally {
  await browser.close();
}

console.log("G1_BROWSER_VERIFICATION_PASS", JSON.stringify(results, null, 2));
