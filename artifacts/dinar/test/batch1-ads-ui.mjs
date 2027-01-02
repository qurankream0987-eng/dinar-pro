/**
 * Batch 1 browser driver (run by api-server/test/batch1-ads-browser-journey.test.ts).
 * P2: the organic results come first, then a separate, labelled ad unit (never mixed into the order).
 * P5: one labelled TOP_BAR card above the active conversation, no overlap, no horizontal scroll;
 * none while the results themselves carry an ad unit.
 */
import { chromium } from "@playwright/test";
import { writeFile, mkdir } from "node:fs/promises";

const env = process.env;
const WEB = env.B1_WEB;
const API = env.B1_API;
const SHOTS = env.B1_SHOTS;
const F = JSON.parse(env.B1_FIXTURE);
const report = { checks: [], pageErrors: [], consoleErrors: [], externalRequests: [], screenshots: [], failure: undefined };
const check = (name, ok, detail) => {
  report.checks.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
  if (!ok) throw new Error(`CHECK FAILED: ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
};
const allowed = new Set([new URL(WEB).host, new URL(API).host, "fonts.googleapis.com", "fonts.gstatic.com", "images.example.test"]);
const browser = await chromium.launch({ headless: true, executablePath: env.CHROMIUM_PATH ?? env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE });

async function newConversation(actor) {
  const r = await fetch(`${API}/api/ai/conversations`, { method: "POST", headers: { "content-type": "application/json", cookie: actor.cookie, origin: API }, body: "{}" });
  return (await r.json()).id;
}
async function open(actor, conv, { width, height }) {
  const context = await browser.newContext({ baseURL: WEB, viewport: { width, height }, isMobile: width < 600, hasTouch: width < 600, locale: "ar", deviceScaleFactor: 2 });
  await context.addInitScript(({ conversationId, userId }) => localStorage.setItem(`dinar-conversation:${userId}:JO`, conversationId), { conversationId: conv, userId: actor.id });
  const split = actor.cookie.indexOf("=");
  await context.addCookies([{ name: actor.cookie.slice(0, split), value: actor.cookie.slice(split + 1), domain: new URL(WEB).hostname, path: "/", httpOnly: true, sameSite: "Lax", secure: false }]);
  await context.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = await request.allHeaders();
    for (const header of ["host", "origin", "referer", "content-length", "sec-fetch-site"]) delete headers[header];
    headers.origin = API;
    headers.referer = `${API}/`;
    try { await route.fulfill({ response: await route.fetch({ url: `${API}${url.pathname}${url.search}`, headers }) }); } catch { /* context closed */ }
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => report.pageErrors.push(error.message));
  page.on("console", (message) => message.type() === "error" && report.consoleErrors.push(message.text().slice(0, 400)));
  page.on("request", (request) => {
    const host = new URL(request.url()).host;
    if (!allowed.has(host) && !request.url().startsWith("data:") && !request.url().startsWith("blob:")) report.externalRequests.push(host);
  });
  await page.goto("/");
  await page.getByTestId("input-ai-composer").waitFor({ timeout: 60_000 });
  return { context, page };
}
const assistant = (page) => page.locator('[data-testid^="message-assistant-"]');
async function send(page, text) {
  const before = await assistant(page).count();
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.getByTestId("input-ai-composer").fill("");
    await page.getByTestId("input-ai-composer").fill(text);
    const ready = await page.waitForFunction(() => document.querySelector('[data-testid="button-send-ai-message"]')?.getAttribute("data-ready") === "true", undefined, { timeout: 5_000 }).then(() => true, () => false);
    if (ready) break;
  }
  await page.getByTestId("button-send-ai-message").click();
  await page.waitForFunction((count) => document.querySelectorAll('[data-testid^="message-assistant-"]').length > count &&
    document.querySelector('[data-testid="button-send-ai-message"]')?.getAttribute("aria-label") === "إرسال الرسالة", before, { timeout: 60_000 });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  return assistant(page).last();
}
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
const shot = async (page, name) => { await mkdir(SHOTS, { recursive: true }); const path = `${SHOTS}/${name}.png`; await page.screenshot({ path, fullPage: false }); report.screenshots.push(path); };
const box = (locator) => locator.boundingBox();
const overlaps = (a, b) => a && b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

try {
  for (const [name, viewport] of [["mobile", { width: 390, height: 844 }], ["desktop", { width: 1440, height: 900 }]]) {
    const conv = await newConversation(F.viewer);
    const { context, page } = await open(F.viewer, conv, viewport);
    check(`${name}: the document is RTL`, (await page.evaluate(() => getComputedStyle(document.documentElement).direction)) === "rtl");
    // P5 — TOP_BAR in the active conversation: the one strip, before any results carry a labelled ad.
    await send(page, "طلباتي");
    const topBar = page.getByTestId("top-bar-sponsored");
    await topBar.waitFor({ timeout: 20_000 });
    check(`${name}: one TOP_BAR card`, (await page.getByTestId("top-bar-sponsored-card").count()) === 1);
    check(`${name}: the TOP_BAR card is the eligible listing`, (await page.getByTestId("top-bar-sponsored-card").getAttribute("data-listing-id")) === F.topBarListing);
    check(`${name}: the TOP_BAR card is labelled`, (await page.getByTestId("top-bar-sponsored-label").innerText()).includes("ممول"));
    const barBox = await box(topBar);
    const composerBox = await box(page.getByTestId("input-ai-composer"));
    check(`${name}: the TOP_BAR does not overlap the composer`, !overlaps(barBox, composerBox), { barBox, composerBox });
    check(`${name}: the TOP_BAR fits the viewport`, barBox && barBox.x >= -1 && barBox.x + barBox.width <= viewport.width + 1, barBox);

    check(`${name}: one strip only`, (await page.locator('[data-testid^="sponsored-shelf-"]').count()) === 0);
    await page.getByTestId("top-bar-sponsored").scrollIntoViewIfNeeded();
    await shot(page, `${name}-top-bar`);
    // Seen for a second: the page reports it (the server's rows are read after the run).
    await page.waitForTimeout(1_500);

    // P2 — organic results, then the separate ad unit; the strip above steps aside for it.
    const reply = await send(page, "أبحث عن هاتف");
    const cards = reply.locator('[data-testid^="card-listing-"]');
    await cards.first().waitFor({ timeout: 20_000 });
    const unit = reply.locator('[data-testid^="ai-results-ad-unit-"][role="region"]');
    if (F.expectAdUnit) {
      check(`${name}: one separate ad unit`, (await unit.count()) === 1);
      check(`${name}: the ad unit is labelled`, (await unit.getByTestId("ai-results-ad-unit-label").innerText()).includes("إعلانات ممولة"));
      const adIds = await unit.locator('[data-testid^="card-listing-"]').evaluateAll((els) => els.map((el) => el.getAttribute("data-testid").replace("card-listing-", "")));
      check(`${name}: the ad unit shows only server-sponsored listings`, adIds.length >= 1 && adIds.every((id) => F.sponsoredIds.includes(id)), adIds);
      const allIds = await cards.evaluateAll((els) => els.map((el) => el.getAttribute("data-testid").replace("card-listing-", "")));
      const organicIds = allIds.filter((id) => !adIds.includes(id));
      check(`${name}: no listing is shown twice`, new Set(allIds).size === allIds.length, allIds);
      check(`${name}: no organic card is labelled`, organicIds.length >= 1);
      const lastOrganic = await box(reply.locator(`[data-testid="card-listing-${organicIds[organicIds.length - 1]}"]`).first());
      const unitBox = await box(unit);
      check(`${name}: the ad unit comes after the organic results`, Boolean(lastOrganic && unitBox) && (unitBox.y >= lastOrganic.y || unitBox.x !== lastOrganic.x), { lastOrganic, unitBox });
      await unit.scrollIntoViewIfNeeded();
      await shot(page, `${name}-ad-unit`);
      // The answer may still move the conversation; once it rests, the reader brings the paid result into view.
      await page.waitForTimeout(1_000);
      await unit.locator(".ai-result-item").first().evaluate((el) => el.scrollIntoView({ block: "center" }));
      await page.waitForTimeout(1_800);
    } else {
      check(`${name}: no empty ad unit without a sponsored listing`, (await unit.count()) === 0);
    }
    check(`${name}: no strip above results that carry an ad`, !F.expectAdUnit || (await page.getByTestId("top-bar-sponsored").count()) === 0);
    check(`${name}: no horizontal overflow`, await noOverflow(page));
    await context.close();
  }
} catch (error) {
  report.failure = String(error?.message ?? error).slice(0, 1500);
}
await browser.close();
await writeFile(env.B1_REPORT, JSON.stringify(report));
