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

  // 1. Viewer (owner design 2026-12-28): one featured banner at the top of the home screen; in a conversation the same
  // campaign is the one line above the thread; ADS_PREFERENCES turns both off, and that survives a reload.
  const viewer = await openUser(browser, { webBase, apiOrigin, cookie: F.viewer.cookie, label: "viewer", recorder });
  await viewer.page.goto("/", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await viewer.page.getByTestId("input-ai-composer").waitFor({ timeout: 60_000 });
  const hero = viewer.page.getByTestId("hero-sponsored");
  await hero.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await hero.getByTestId("hero-sponsored-label").innerText()).trim(), "إعلان ممول");
  assert.ok((await hero.innerText()).includes(F.heroTitle));
  assert.equal(await viewer.page.locator('[data-testid="top-bar-sponsored"], [data-testid="conversation-ad-shelf"]').count(), 0, "the banner is the only ad of the home column");
  const banner = await hero.boundingBox();
  assert.ok(banner.height <= viewer.page.viewportSize().height / 4, `the banner stays low (${banner.height})`);
  checks.push("the home screen has one labelled banner");

  const prefReply = await viewer.say("إعدادات إعلاناتي");
  const prefCard = prefReply.getByTestId("ads-preferences-card");
  await prefCard.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal(await prefCard.locator('[data-testid^="ads-pref-toggle-"]').count(), 12, "all 12 ad placement switches rendered");

  const strip = viewer.page.getByTestId("top-bar-sponsored");
  // A phone has room for one paid thing at a time: while the bird is out, the other ads wait.
  const phone = viewer.page.viewportSize();
  if (await viewer.page.getByTestId("jassim-bird-sky").isVisible())
    for (const other of ["top-bar-sponsored", "conversation-ad-shelf"])
      assert.equal(await viewer.page.locator(`[data-testid="${other}"]:visible`).count(), 0, `${other} waits while the bird is out`);
  await viewer.page.setViewportSize({ width: 1280, height: 900 });
  if (await viewer.page.getByTestId("jassim-bird-sky").isVisible()) await viewer.page.getByTestId("jassim-bird-sky").locator(".jb-close").click();
  await strip.waitFor({ state: "visible", timeout: 30_000 });
  assert.equal((await strip.getByTestId("top-bar-sponsored-label").innerText()).trim(), "إعلان ممول");
  assert.ok((await strip.innerText()).includes(F.heroTitle));
  assert.equal(await hero.count(), 0, "the banner belongs to the home screen only");
  checks.push("the promoted ad is the one line above the conversation");
  await viewer.page.setViewportSize(phone);

  await viewer.widths("ads preferences card", prefCard, [320, 390, 1280]);

  // Toggle HERO off -> persists across reload and hides it in both places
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
  assert.equal(await strip.count(), 0, "no line after the viewer turned HERO off");
  await viewer.page.goto("/", { waitUntil: "domcontentloaded" });
  await viewer.page.getByTestId("input-ai-composer").waitFor({ timeout: 60_000 });
  await viewer.page.waitForTimeout(1_500);
  assert.equal(await hero.count(), 0, "no banner after the viewer turned HERO off");
  checks.push("toggling HERO preference persists across reload and hides the ad in both places");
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

  // 3b. The sidebar on a phone and a desktop: conversations take the room; the ad opens in the conversation.
  for (const [name, width, height] of [["phone", 390, 844], ["desktop", 1280, 900]]) {
    const { page, context } = await openUser(browser, { webBase, apiOrigin, cookie: F.side.cookie, label: `sidebar-${name}`, recorder });
    await page.setViewportSize({ width, height });
    await page.goto("/", { waitUntil: "domcontentloaded", timeout: 60_000 });
    await page.getByTestId("input-ai-composer").waitFor({ timeout: 60_000 });
    if (name === "phone") {
      assert.equal(await page.getByTestId("sidebar-sponsored").count(), 0, "a closed drawer asks for no ad");
      await page.getByTestId("button-toggle-conversation-history").click();
    }
    const card = page.getByTestId("sidebar-sponsored-card");
    await card.waitFor({ state: "visible", timeout: 30_000 });
    await page.getByTestId("sidebar-account-usage").waitFor({ state: "visible", timeout: 30_000 });
    const text = await card.innerText();
    for (const part of [F.sideTitle, "إعلان ممول", "45.000", "عمان"]) assert.ok(text.includes(part), `${name}: the card says ${part}`);
    assert.deepEqual(await page.locator(".ai-history-group h3").allInnerTexts(), ["اليوم", "أمس", "آخر 7 أيام"]);
    await page.screenshot({ path: `${resultPath.replace(/\.json$/, "")}-sidebar-${name}.png` });
    const box = async (locator) => { const b = await locator.boundingBox(); assert.ok(b); return b; };
    const row = ["link-history-account", "sidebar-account-usage", "button-market", "link-history-settings"];
    const middles = await Promise.all(row.map(async (id) => { const b = await box(page.locator(`#ai-conversation-history [data-testid="${id}"]`)); return b.y + b.height / 2; }));
    assert.ok(Math.max(...middles) - Math.min(...middles) < 6, `${name}: one bottom row`);
    const tops = await Promise.all(["nav-my-listings", "nav-my-store"].map(async (id) => (await box(page.getByTestId(id))).y));
    assert.equal(tops[0], tops[1], `${name}: one row of shortcuts`);
    const list = await box(page.locator("#conversation-history-list"));
    assert.ok(list.height > height * 0.38, `${name}: the conversations take the biggest space (${list.height})`);
    const old = page.getByTestId(`conversation-${F.sideChats["قديمة"]}`);
    assert.equal(await old.count(), 0);
    await page.getByTestId("button-toggle-all-conversations").click();
    await old.waitFor({ state: "visible" });
    await page.getByTestId("button-sidebar-search").click();
    await page.getByTestId("input-conversation-search").fill("أمس");
    await page.waitForFunction(() => document.querySelectorAll(".ai-history-item").length === 1);
    await page.getByTestId("button-sidebar-search").click();
    await page.getByTestId("sidebar-account-usage").locator("summary").click();
    const panel = await box(page.locator(".ai-sidebar-plan-panel"));
    assert.ok(panel.x >= 0 && panel.x + panel.width <= width && panel.y >= 0, `${name}: the usage panel is on the screen`);
    await page.screenshot({ path: `${resultPath.replace(/\.json$/, "")}-sidebar-${name}-plan.png` });
    await page.getByTestId("sidebar-account-usage").locator("summary").click();
    // From the empty start on the phone; on the desktop from the line above an open conversation, beside
    // which the sidebar keeps its own card with another product.
    let opened = card;
    if (name === "desktop") {
      await page.getByTestId(`conversation-${F.sideChats["اليوم"]}`).click();
      opened = page.getByTestId("top-bar-sponsored-card");
      await opened.waitFor({ state: "visible", timeout: 30_000 });
      await page.waitForTimeout(1_000);
      await card.waitFor({ state: "visible", timeout: 10_000 });
      assert.notEqual(await card.getAttribute("data-listing-id"), await opened.getAttribute("data-listing-id"), "two spaces, two products");
    }
    const [listingId, title] = [await opened.getAttribute("data-listing-id"), name === "desktop" ? F.heroTitle : F.sideTitle];
    await opened.click();
    const product = page.getByTestId("sponsored-product");
    await product.getByRole("heading", { name: title }).first().waitFor({ state: "visible", timeout: 30_000 });
    assert.equal(await product.getAttribute("data-listing-id"), listingId);
    assert.ok(!page.url().includes("/listings/"), "it opens inside the conversation");
    await page.waitForTimeout(600);
    await page.screenshot({ path: `${resultPath.replace(/\.json$/, "")}-sidebar-${name}-product.png` });
    assert.ok((await box(product)).y < height * 0.6, `${name}: the product is in view`);
    await page.getByTestId("button-close-sponsored-product").click();
    assert.equal(await product.count(), 0);
    checks.push(`sidebar ${name}: rows, groups, search, usage and the ad's product inside the conversation`);
    await context.close();
  }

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
