/**
 * Smart card engine 1A-4 in a real browser: the signed-in user's own server cards (issued and stored by
 * the server; every tap goes to /api/smart-store/cards/:id/events), on a phone (390) and a desktop (1440).
 * Env: ENGINE_WEB_BASE, ENGINE_COOKIE, ENGINE_CARDS (JSON {food, furniture, outfit, services, set, listing}),
 * ENGINE_RESULT (report path; screenshots are written next to it).
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const base = process.env.ENGINE_WEB_BASE;
const ids = JSON.parse(process.env.ENGINE_CARDS);
const report = { widths: [], checks: [], pageErrors: [], consoleErrors: [], unexpectedExternalRequests: [], eventPosts: 0 };
const check = (name) => report.checks.push(name);
const settle = (page) => page.evaluate(async () => { await document.fonts.ready; await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
const resize = async (page, width) => { await page.setViewportSize({ width, height: 1000 }); await settle(page); };
const card = (page, id) => page.locator(`[data-card-id="${id}"] [data-testid="smart-store-card"]`);
const revision = async (page, id) => Number(await card(page, id).getAttribute("data-revision"));
async function waitRevision(page, id, value) {
  await page.waitForFunction(([cid, v]) => Number(document.querySelector(`[data-card-id="${cid}"] [data-testid="smart-store-card"]`)?.getAttribute("data-revision")) === v, [id, value]);
  await page.waitForFunction((cid) => document.querySelector(`[data-card-id="${cid}"] [data-testid="smart-store-card"]`)?.getAttribute("aria-busy") !== "true", id); // idle: the renderer omits aria-busy (b7729ee)
}
async function serverCard(context, id) {
  const response = await context.request.get(`/api/smart-store/cards/${id}`);
  assert.equal(response.status(), 200);
  const body = await response.json();
  return body.card ?? body;
}

let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH ?? process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const context = await browser.newContext({ baseURL: base, viewport: { width: 390, height: 1000 }, locale: "ar", reducedMotion: "reduce", deviceScaleFactor: 2 });
  const cookie = process.env.ENGINE_COOKIE;
  const split = cookie.indexOf("=");
  await context.addCookies([{ name: cookie.slice(0, split), value: cookie.slice(split + 1), domain: new URL(base).hostname, path: "/", httpOnly: true, sameSite: "Lax" }]);
  await context.route("https://fonts.googleapis.com/**", (r) => r.fulfill({ status: 200, contentType: "text/css", body: "/* isolated fixture */" }));
  await context.route("https://fonts.gstatic.com/**", (r) => r.fulfill({ status: 200, body: "" }));
  context.on("request", (request) => {
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && url.host !== new URL(base).host && !["fonts.googleapis.com", "fonts.gstatic.com", "images.example.test"].includes(url.hostname)) report.unexpectedExternalRequests.push(url.hostname);
    if (request.method() === "POST" && /\/api\/smart-store\/cards\/[^/]+\/events$/.test(url.pathname)) report.eventPosts++;
  });
  const page = await context.newPage();
  page.on("pageerror", (e) => report.pageErrors.push(e.message));
  // The one 409 is the stale-revision step below (expected); any other console error fails.
  let expected409 = 0;
  page.on("console", (m) => {
    if (m.type() !== "error") return;
    if (/status of 409/.test(m.text()) && expected409 === 1) { expected409 = 2; return; }
    report.consoleErrors.push(m.text());
  });

  const all = [ids.food, ids.furniture, ids.outfit, ids.services, ids.set, ids.listing];
  await page.goto(`/dev/smart-store?cards=${all.join(",")}`);
  await page.waitForFunction((n) => Number(document.querySelector('[data-testid="server-cards"]')?.getAttribute("data-loaded")) === n, all.length);
  check("loaded-server-cards");

  // ── Food: the layered stack follows every tap; the server prices it. ───────────────────────────
  const food = card(page, ids.food);
  assert.equal(await food.getAttribute("data-stage"), "LAYERED_STACK");
  assert.equal(await food.getAttribute("data-size"), "WIDE");
  assert.equal(await food.locator('[data-testid="smart-stage"]').getAttribute("data-stage-mode"), "LAYERED_STACK");
  assert.match(await food.locator('[data-testid="smart-stage"]').innerText(), /معاينة توضيحية/, "an illustration says so");
  assert.equal(await food.locator("legend", { hasText: "تخصيص البرغر" }).count(), 0, "the stage draws its group once");
  assert.equal(await food.locator("legend", { hasText: "إضافات الوجبة" }).count(), 1, "the meal's sides stay a normal group");
  assert.ok((await food.locator("img").first().getAttribute("src")).includes("burger"), "the product photo leads the card");
  const pickles = food.getByTestId("stage-layer-pickles");
  assert.equal(await pickles.getAttribute("aria-pressed"), "false");
  const box = await pickles.boundingBox();
  assert.ok(box.height >= 44, `touch target ${box.height}`);
  const before = (await serverCard(context, ids.food)).quote.total;
  await pickles.click();
  await waitRevision(page, ids.food, 2);
  assert.equal(await pickles.getAttribute("aria-pressed"), "true");
  const afterPickles = (await serverCard(context, ids.food)).quote.total;
  assert.equal(afterPickles.minor, before.minor, "a free layer leaves the total");
  assert.equal((await food.getByTestId("smart-card-total").innerText()).trim(), afterPickles.label, "the server's label on screen");
  // Keyboard: Space on a focused layer toggles it (cheese off → the server's lower total).
  const cheese = food.getByTestId("stage-layer-cheese");
  await cheese.focus();
  await page.keyboard.press("Space");
  await waitRevision(page, ids.food, 3);
  assert.equal(await cheese.getAttribute("aria-pressed"), "false");
  const fromServer = await serverCard(context, ids.food);
  assert.equal((await food.getByTestId("smart-card-total").innerText()).trim(), fromServer.quote.total.label, "the total on screen is the server's");
  assert.equal(fromServer.quote.total.minor, before.minor - 350, "removing the cheese removes its server price");
  check("food-stage-events-and-server-total");

  // ── Stale: the card changed elsewhere; the tap is refused and the current card is shown. ─────────
  const current = await revision(page, ids.food);
  const behind = await context.request.post(`/api/smart-store/cards/${ids.food}/events`, { data: { type: "SELECT_OPTION", cardId: ids.food, revision: current, groupId: "custom", optionId: "sauce", selected: false } });
  assert.equal(behind.status(), 200);
  expected409 = 1;
  await food.getByTestId("stage-layer-pickles").click();
  await page.waitForSelector(`[data-card-id="${ids.food}"] [data-testid="smart-card-stale"]`);
  await waitRevision(page, ids.food, current + 1);
  assert.equal(await food.getByTestId("stage-layer-sauce").getAttribute("aria-pressed"), "false", "the newer server state is shown");
  assert.equal(await food.getByTestId("stage-layer-pickles").getAttribute("aria-pressed"), "true", "the refused tap changed nothing");
  check("stale-revision-shows-current-card");

  // ── Furniture: the studio shows the real photo; the colour is a server selection. ─────────────────
  const sofa = card(page, ids.furniture);
  assert.equal(await sofa.getAttribute("data-stage"), "PRODUCT_STUDIO");
  const studio = sofa.getByTestId("smart-stage-studio");
  assert.ok((await studio.locator("img").first().getAttribute("src")).includes("sofa"), "the real product photo, not a drawing");
  assert.equal(await sofa.locator('[aria-label="الصورة التالية"]').count(), 0, "the gallery is not repeated beside the studio");
  await sofa.getByRole("button", { name: /كحلي/ }).click();
  await waitRevision(page, ids.furniture, 2);
  assert.match(await studio.innerText(), /اللون: كحلي/);
  assert.equal(await sofa.getByRole("button", { name: /كحلي/ }).getAttribute("aria-pressed"), "true");
  check("studio-real-photo-and-colour");

  // ── Outfit: named garment groups on the mannequin. ───────────────────────────────────────────────
  const outfit = card(page, ids.outfit);
  assert.equal(await outfit.getAttribute("data-stage"), "MANNEQUIN");
  const mannequin = outfit.getByTestId("smart-stage");
  assert.equal(await mannequin.getByRole("button", { name: /رمادي/ }).count(), 0, "an unavailable colour is not offered");
  await mannequin.getByRole("button", { name: /أسود/ }).click();
  await waitRevision(page, ids.outfit, 2);
  assert.equal(await mannequin.getByRole("button", { name: /أسود/ }).getAttribute("aria-pressed"), "true");
  check("mannequin-outfit");

  // ── Rapid taps: three clicks in the same instant send one event; the card moves exactly one step. ──
  const postsBefore = report.eventPosts;
  const sofaRevision = await revision(page, ids.furniture);
  await sofa.getByRole("button", { name: /أخضر/ }).evaluate((button) => { button.click(); button.click(); button.click(); });
  await waitRevision(page, ids.furniture, sofaRevision + 1);
  await page.waitForTimeout(400);
  assert.equal(report.eventPosts - postsBefore, 1, "one event for three instant clicks");
  assert.equal(await revision(page, ids.furniture), sofaRevision + 1);
  assert.equal((await serverCard(context, ids.furniture)).revision, sofaRevision + 1, "the server moved one step too");
  check("rapid-taps-one-event");

  // ── Services and sets: no stage, sized by content. ───────────────────────────────────────────────
  assert.equal(await card(page, ids.services).getAttribute("data-stage"), "GALLERY");
  assert.equal(await card(page, ids.services).getAttribute("data-subject"), "SERVICE");
  assert.equal(await card(page, ids.set).getAttribute("data-subject"), "PRODUCT_SET");
  assert.equal(await card(page, ids.listing).getAttribute("data-stage"), "GALLERY", "a real listing has no options yet");
  check("services-sets-listing");

  // ── Sizes on a phone and a desktop; no horizontal scroll. ───────────────────────────────────────
  const limits = { COMPACT: 360, MEDIUM: 480, WIDE: 680 };
  for (const width of [390, 1440]) {
    await resize(page, width);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, `no horizontal scroll at ${width}`);
    for (const id of all) {
      const element = card(page, id);
      const size = await element.getAttribute("data-size");
      const rect = await element.boundingBox();
      assert.ok(rect.width <= limits[size] + 1, `${size} card is ${rect.width}px at ${width}`);
      if (width === 390) assert.ok(rect.width >= 330, `a phone card uses the column (${rect.width}px)`);
    }
    if (width === 1440) {
      // A wide card with a stage opens into two columns on a desktop.
      const stageBox = await food.getByTestId("smart-stage").boundingBox();
      const legendBox = await food.locator("legend", { hasText: "إضافات الوجبة" }).boundingBox();
      assert.ok(Math.abs(stageBox.y - legendBox.y) < stageBox.height, "stage and options side by side");
      assert.ok(Math.abs(stageBox.x - legendBox.x) > 100, "two columns");
    }
    // Chip «remove» controls: a 44×44 touch target at every width (the outfit card carries request chips).
    const chipRemove = page.locator('[data-testid^="chip-remove-"]');
    assert.ok((await chipRemove.count()) >= 1, "the outfit card shows request chips");
    for (const box of await chipRemove.evaluateAll((els) => els.map((el) => { const r = el.getBoundingClientRect(); return [r.width, r.height]; }))) assert.ok(box[0] >= 44 && box[1] >= 44, `chip remove target ${box} at ${width}`);
    report.widths.push(width);
    await page.screenshot({ path: `${process.env.ENGINE_RESULT}.cards-${width}.png`, fullPage: true });
    await food.screenshot({ path: `${process.env.ENGINE_RESULT}.food-${width}.png` });
    await sofa.screenshot({ path: `${process.env.ENGINE_RESULT}.sofa-${width}.png` });
  }
  check("sizes-390-1440");
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.consoleErrors, []);
  assert.deepEqual(report.unexpectedExternalRequests, []);
} catch (error) {
  report.failure = error.stack ?? error.message;
} finally {
  await browser?.close();
  writeFileSync(process.env.ENGINE_RESULT, JSON.stringify(report));
}
