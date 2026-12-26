import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { createRecorder, openUser } from "./sc-ui-session.mjs";

const env = process.env;
const webBase = env.ADS_UI_WEB;
const apiOrigin = env.ADS_UI_API;
const resultPath = env.ADS_UI_RESULT;
const F = JSON.parse(env.ADS_UI_FIXTURE);

const recorder = createRecorder(webBase, apiOrigin);
const checks = [];
let failure;
let browser;

try {
  browser = await chromium.launch({
    headless: true,
    executablePath: env.CHROMIUM_PATH ?? env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE,
  });

  // 1. Viewer: empty start screen has NO HeroSponsored; active conversation shows HeroSponsored + ADS_PREFERENCES toggle + reload persistence
  const viewer = await openUser(browser, { webBase, apiOrigin, cookie: F.viewer.cookie, label: "viewer", recorder });
  await viewer.page.goto("/", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await viewer.page.getByTestId("input-ai-composer").waitFor({ timeout: 60_000 });
  assert.equal(await viewer.page.getByTestId("hero-sponsored").count(), 0, "empty start screen stays ad-free");
  checks.push("empty start screen has no HeroSponsored");

  const prefReply = await viewer.say("إعدادات إعلاناتي");
  const prefCard = prefReply.getByTestId("ads-preferences-card");
  await prefCard.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await prefCard.locator('[data-testid^="ads-pref-toggle-"]').count(), 12, "all 12 ad placement switches rendered");

  const hero = viewer.page.getByTestId("hero-sponsored");
  await hero.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await hero.getByTestId("hero-sponsored-label").innerText()).trim(), "إعلان ممول");
  assert.ok((await hero.innerText()).includes(F.heroTitle));
  checks.push("HeroSponsored renders in active conversation thread with sponsored label");

  await viewer.widths("ads preferences card", prefCard, [320, 390, 1280]);

  // Toggle HERO off -> persists across reload and hides HeroSponsored
  await prefCard.getByTestId("ads-pref-toggle-HERO").click();
  await viewer.page.waitForFunction(
    () => document.querySelector('[data-testid="ads-pref-HERO"]')?.getAttribute("data-visible") === "false",
    undefined,
    { timeout: 15_000 },
  );
  await viewer.page.reload({ waitUntil: "domcontentloaded" });
  await viewer.page.getByTestId("ads-preferences-card").waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await viewer.page.getByTestId("ads-pref-HERO").getAttribute("data-visible"), "false", "reloaded conversation reflects live HERO=false");
  await viewer.page.waitForTimeout(800);
  assert.equal(await viewer.page.getByTestId("hero-sponsored").count(), 0, "HeroSponsored hidden after viewer toggled HERO off");
  checks.push("toggling HERO preference persists across reload and hides HeroSponsored");
  await viewer.context.close();

  // 2. Seller: ADS_OPTIONS, ADS_GO_SELL, and ADS_CAMPAIGN cards inside PromotionSurface
  const seller = await openUser(browser, { webBase, apiOrigin, cookie: F.seller.cookie, label: "seller", recorder });
  await seller.page.goto("/", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await seller.page.getByTestId("input-ai-composer").waitFor({ timeout: 60_000 });

  const adviceReply = await seller.say("ما الفرق بين الإعلان الرئيسي وترويج منتج؟");
  const adviceCard = adviceReply.getByTestId("ads-advice-card");
  await adviceCard.waitFor({ state: "visible", timeout: 30_000 });
  checks.push("ADS_OPTIONS card renders catalog options in PromotionSurface");

  const goSellReply = await seller.say("أريد زبائن أكثر");
  const goSellCard = goSellReply.getByTestId("ads-go-sell-card");
  await goSellCard.waitFor({ state: "visible", timeout: 30_000 });
  assert.ok((await goSellCard.innerText()).includes("بلا ضمان بيع"), "Go Sell card states no guaranteed sale");
  checks.push("ADS_GO_SELL card renders truthfully in PromotionSurface");

  const campaignReply = await seller.say(`روّج إعلاني ${F.heroTitle}`);
  const campaignCard = campaignReply.getByTestId("ads-campaign-card");
  await campaignCard.waitFor({ state: "visible", timeout: 30_000 });
  await seller.widths("ads campaign card", campaignCard, [320, 390, 1280]);
  checks.push("ADS_CAMPAIGN card renders in PromotionSurface and passes 320/390/1280px RTL checks");
  await seller.context.close();

  // 3. Store employee: STAFF_STATS card in BirdSurface
  const staff = await openUser(browser, { webBase, apiOrigin, cookie: F.staff.cookie, label: "staff", recorder });
  await staff.page.goto("/", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await staff.page.getByTestId("input-ai-composer").waitFor({ timeout: 60_000 });

  const statsReply = await staff.say("إحصاءات حملات جاسم الطائر");
  const statsCard = statsReply.getByTestId("jassim-bird-staff-stats");
  await statsCard.waitFor({ state: "visible", timeout: 30_000 });
  const statsText = await statsCard.innerText();
  assert.ok(statsText.includes(F.heroTitle), "staff sees delegated campaign aggregate stats");
  assert.ok(!statsText.includes("5.000"), "staff card never leaks campaign budget/price");
  checks.push("STAFF_STATS renders in BirdSurface for delegated employee without budget leakage");
  await staff.context.close();

  // 4. Admin: CreativeReviewQueue in /admin/promotions
  const admin = await openUser(browser, { webBase, apiOrigin, cookie: F.admin.cookie, label: "admin", recorder });
  await admin.page.setViewportSize({ width: 1280, height: 900 });
  await admin.page.goto("/admin/promotions", { waitUntil: "domcontentloaded", timeout: 60_000 });
  const queue = admin.page.getByTestId("admin-creative-review-queue");
  await queue.waitFor({ state: "visible", timeout: 45_000 });
  const row = queue.getByTestId(`admin-review-row-${F.reviewListingId}`);
  await row.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await row.getAttribute("data-state"), "SUBMITTED");

  await row.getByTestId(`admin-review-start-${F.reviewListingId}`).click();
  await admin.page.waitForFunction(
    (id) => document.querySelector(`[data-testid="admin-review-row-${id}"]`)?.getAttribute("data-state") === "IN_REVIEW",
    F.reviewListingId,
    { timeout: 15_000 },
  );
  await row.getByTestId(`admin-review-approve-${F.reviewListingId}`).click();
  await admin.page.waitForFunction(
    (id) => document.querySelector(`[data-testid="admin-review-row-${id}"]`)?.getAttribute("data-state") === "APPROVED",
    F.reviewListingId,
    { timeout: 15_000 },
  );
  checks.push("Admin CreativeReviewQueue transitions SUBMITTED -> IN_REVIEW -> APPROVED");
  await admin.context.close();
} catch (err) {
  failure = err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err);
} finally {
  writeFileSync(
    resultPath,
    JSON.stringify(
      {
        checks: [...checks, ...recorder.checks],
        steps: recorder.steps,
        failure,
        pageErrors: recorder.pageErrors,
        consoleErrors: recorder.consoleErrors,
        externalRequests: recorder.externalRequests,
        horizontalOverflow: recorder.horizontalOverflow,
      },
      null,
      2,
    ),
  );
  await browser?.close().catch(() => undefined);
}
