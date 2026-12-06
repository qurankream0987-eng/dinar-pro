/**
 * Browser half of api-server/test/product-options-browser-journey.test.ts (1B). Drives one real
 * options card on /dev/smart-store and the cart page, at 390 and 1440. Writes a JSON report.
 */
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { chromium } from "@playwright/test";

const base = process.env.OPT_WEB_BASE;
const cardId = process.env.OPT_CARD;
const ids = JSON.parse(process.env.OPT_IDS);
const report = { widths: [], checks: [], pageErrors: [], consoleErrors: [], unexpectedExternalRequests: [], eventPosts: 0, screenshots: [] };
/** OPT_SHOTS turns on PNG capture (opt-in; the assertions are identical with or without it). */
const shots = process.env.OPT_SHOTS;
async function capture(page, name) {
  if (!shots) return;
  // Evidence capture is best-effort: a screenshot must never decide the journey's result.
  try {
    await page.screenshot({ path: `${shots}/${name}.page.png` });
    await cardEl(page).screenshot({ path: `${shots}/${name}.card.png` }).catch(() => undefined);
    report.screenshots.push(name);
  } catch (error) {
    report.screenshotFailures = [...(report.screenshotFailures ?? []), `${name}: ${String(error?.message ?? error).slice(0, 120)}`];
  }
}
const check = (name) => report.checks.push(name);
const settle = (page) => page.evaluate(async () => { await document.fonts.ready; await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))); });
const cardEl = (page) => page.locator(`[data-card-id="${cardId}"] [data-testid="smart-store-card"]`);
async function waitRevision(page, value) {
  await page.waitForFunction(([cid, v]) => {
    const el = document.querySelector(`[data-card-id="${cid}"] [data-testid="smart-store-card"]`);
    return Number(el?.getAttribute("data-revision")) === v && el?.getAttribute("aria-busy") !== "true";
  }, [cardId, value]);
}
/** The control for one option value: a stage layer when the stage draws it, else the group's own control. */
async function control(page, optionId, label) {
  const layer = cardEl(page).getByTestId(`stage-layer-${optionId}`);
  if (await layer.count()) return { el: layer, kind: "layer" };
  const button = cardEl(page).locator(`button[aria-label^="${label}"]`);
  if (await button.count()) return { el: button.first(), kind: "button" };
  return { el: cardEl(page).locator("label", { hasText: label }).locator("input"), kind: "input" };
}
async function serverCard(context) {
  const response = await context.request.get(`/api/smart-store/cards/${cardId}`);
  assert.equal(response.status(), 200);
  const body = await response.json();
  return body.card ?? body;
}
async function noOverflow(page, width) {
  const box = await cardEl(page).boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= width + 0.5, `the card fits ${width}: ${JSON.stringify(box)}`);
  assert.equal(await cardEl(page).evaluate((el) => el.scrollWidth - el.clientWidth), 0, `no scroll inside the card at ${width}`);
}

let browser;
try {
  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH ?? process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  const context = await browser.newContext({ baseURL: base, viewport: { width: 390, height: 1000 }, locale: "ar", reducedMotion: "reduce", deviceScaleFactor: 2 });
  const cookie = process.env.OPT_COOKIE;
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
  page.on("console", (m) => { if (m.type() === "error") report.consoleErrors.push(m.text()); });

  await page.goto(`/dev/smart-store?cards=${cardId}`);
  await page.waitForFunction(() => Number(document.querySelector('[data-testid="server-cards"]')?.getAttribute("data-loaded")) === 1);
  const card = cardEl(page);
  assert.equal(await card.getAttribute("data-stage"), "LAYERED_STACK", "a burger with real add-ons gets the burger stage");
  check("loaded-real-options-card");

  // Sold-out values are visible and cannot be chosen; nothing is preselected; no final total yet.
  const family = await control(page, ids.family, "عائلي");
  assert.equal(await family.el.isDisabled(), true, "the sold-out size is disabled");
  const onion = await control(page, ids.onion, "بصل مكرمل");
  report.onionControl = onion.kind;
  assert.equal(await onion.el.isDisabled(), true, `the sold-out add-on is disabled (${onion.kind})`);
  assert.match(await card.innerText(), /اختر الحجم/, "the server says which required choice is missing");
  const first = await serverCard(context);
  assert.equal(first.quote.final, false);
  check("sold-out-disabled-required-shown");

  // Choose: size large, cheese, sauce — each tap is one server event; the shown total is the server's.
  let revision = Number(await card.getAttribute("data-revision"));
  for (const [optionId, label] of [[ids.large, "كبير"], [ids.cheese, "جبنة شيدر"], [ids.sauce, "صوص خاص"]]) {
    const { el, kind } = await control(page, optionId, label);
    if (kind === "input") await el.check(); else await el.click();
    revision += 1;
    await waitRevision(page, revision);
  }
  const chosen = await serverCard(context);
  assert.equal(chosen.quote.final, true);
  assert.equal(chosen.quote.total.minor, 2500 + 1250 + 350 + 150);
  assert.equal((await card.getByTestId("smart-card-total").innerText()).trim(), chosen.quote.total.label, "the server's label on screen");
  check("choices-priced-by-server");

  // The group maximum (2) holds: a third add-on is refused by the server and nothing changes.
  const lettuce = await control(page, ids.lettuce, "خس");
  if (!(await lettuce.el.isDisabled())) {
    if (lettuce.kind === "input") await lettuce.el.click(); else await lettuce.el.click();
    await page.waitForTimeout(400);
    await page.waitForFunction((cid) => document.querySelector(`[data-card-id="${cid}"] [data-testid="smart-store-card"]`)?.getAttribute("aria-busy") !== "true", cardId);
  }
  assert.equal((await serverCard(context)).quote.total.minor, 4250, "the maximum holds");
  assert.equal(Number(await card.getAttribute("data-revision")), revision, "no new revision for a refused tap");
  check("group-maximum-holds");

  // Sizes: the card fits a phone and a desktop.
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await settle(page);
    await noOverflow(page, width);
    report.widths.push(width);
    await capture(page, `options-${width}-rtl`);
    // The same card with direction forced to LTR: captured, never asserted (visual review input).
    // The `dir` attribute is not enough — src/index.css declares `html { direction: rtl }`, which wins
    // over the attribute's UA rule, so the inline style is what actually flips the layout.
    await page.evaluate(() => document.documentElement.style.setProperty("direction", "ltr"));
    await settle(page);
    await capture(page, `options-${width}-ltr`);
    await page.evaluate(() => document.documentElement.style.removeProperty("direction"));
    await settle(page);
  }
  await page.setViewportSize({ width: 390, height: 1000 });
  check("card-fits-390-1440");

  // Add to cart from the card: one event, the exact choice, the price the buyer saw.
  await card.getByTestId("smart-card-primary").click();
  await waitRevision(page, revision + 1);
  check("added-from-card");

  // The cart page shows the line with its chosen options and the server's unit price.
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 1000 });
    await page.goto("/cart");
    const list = page.locator('[data-testid^="list-cart-options-"]');
    await list.first().waitFor({ timeout: 30_000 });
    const text = await list.first().innerText();
    assert.match(text, /كبير/);
    assert.match(text, /جبنة شيدر/);
    assert.match(text, /صوص خاص/);
    assert.match(await page.locator('[data-testid^="text-cart-unit-price-"]').first().innerText(), /4[.,٫]250/);
    assert.equal(await page.locator('[data-testid="alert-cart-options"]').count(), 0, "no option issue on a valid line");
    await capture(page, `cart-${width}-rtl`);
  }
  check("cart-shows-options");
} catch (error) {
  report.failure = String(error?.stack ?? error).slice(0, 1500);
} finally {
  await browser?.close();
  writeFileSync(process.env.OPT_RESULT, JSON.stringify(report));
}
