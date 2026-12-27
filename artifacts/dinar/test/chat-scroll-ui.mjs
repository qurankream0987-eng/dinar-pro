// Run by api-server/test/chat-scroll-browser-journey.test.ts.
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";

const { SCROLL_WEB: web, SCROLL_COOKIE: cookie, SCROLL_SHOTS: shots } = process.env;
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH ?? process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE });
const checks = [];
// The first line of the newest answer, against the thread's own edges and whatever stands above it.
const place = (page) => page.evaluate(() => {
  const thread = document.querySelector('[data-testid="conversation-thread"]');
  const answers = document.querySelectorAll('[data-testid^="message-assistant-"]');
  const box = thread.getBoundingClientRect();
  const strip = document.querySelector('[data-testid="top-bar-sponsored"]')?.getBoundingClientRect();
  return { answerTop: answers[answers.length - 1].getBoundingClientRect().top - box.top, left: thread.scrollHeight - thread.clientHeight - thread.scrollTop, stripEnds: strip ? box.top - strip.bottom : null, top: thread.scrollTop };
});

try {
  for (const [name, width, height] of [["phone", 390, 780], ["tablet", 820, 1100], ["desktop", 1280, 800]]) {
    const context = await browser.newContext({ viewport: { width, height }, locale: "ar" });
    const [key, ...value] = cookie.split("=");
    await context.addCookies([{ name: key, value: value.join("="), url: web }]);
    const page = await context.newPage();
    await page.route("**/api/ads/placements?*", (route) => route.fulfill({ json: { cards: new URL(route.request().url()).searchParams.get("slot") === "TOP_BAR" ? [{ campaignId: "c1", listingId: "l1", title: "طاولة خشب للاختبار", price: "40", currency: "JOD", imagePath: null, path: "/listings/l1", label: "إعلان ممول" }] : [] } }));
    await page.goto(web, { waitUntil: "domcontentloaded" });
    const composer = page.getByTestId("input-ai-composer");
    await composer.waitFor({ timeout: 60_000 });
    const send = async (text) => {
      const before = await page.locator('[data-testid^="message-assistant-"]').count();
      await composer.fill(text); await page.getByTestId("button-send-ai-message").click();
      await page.waitForFunction((count) => document.querySelectorAll('[data-testid^="message-assistant-"]').length > count, before, { timeout: 30_000 });
    };
    const newest = page.locator('[data-testid^="message-assistant-"]').last();
    const wrote = (text) => newest.getByText(text).first().waitFor({ state: "attached", timeout: 60_000 });
    const state = () => newest.getAttribute("data-stream-state");
    const settled = () => page.waitForFunction(() => { const all = document.querySelectorAll('[data-testid^="message-assistant-"]'); return all[all.length - 1]?.getAttribute("data-stream-state") === "complete"; }, undefined, { timeout: 60_000 });

    // A long answer, left alone: its first line stays in view under the sponsored strip.
    await send("كيف أبدأ مكتبة في البيت؟");
    await wrote("الفقرة 24:"); await settled(); await page.waitForTimeout(400);
    let at = await place(page);
    assert.ok(at.answerTop >= 0 && at.answerTop < 60, `${name}: first line at ${at.answerTop}`);
    assert.ok(at.left > 200, `${name}: the rest is below`);
    assert.ok(at.stripEnds !== null && at.stripEnds >= 0, `${name}: the strip ends above the thread (${at.stripEnds})`);
    await page.getByTestId("button-return-to-latest").waitFor();
    if (shots) await page.screenshot({ path: `${shots}/scroll-${name}.png` });

    // The next answer starts in view too, and a reader who goes to the end follows it.
    await send("وكيف أرتب الكتب؟");
    await wrote("الفقرة 14:");
    at = await place(page);
    assert.equal(await state(), "streaming");
    // A tall screen may still hold the whole of what is written: then the end is in view with the start.
    assert.ok(at.answerTop >= 0 && (at.answerTop < 60 || at.left < 4), `${name}: second answer at ${at.answerTop}`);
    await page.getByTestId("button-return-to-latest").click();
    await wrote("الفقرة 24:"); await settled(); await page.waitForTimeout(400);
    assert.ok((await place(page)).left < 96, `${name}: the end is followed after «latest»`);

    // By hand: up stays where it was put; down to the end is followed.
    await send("وماذا عن الإضاءة؟");
    await wrote("الفقرة 12:");
    const box = await page.getByTestId("conversation-thread").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -300); await page.waitForTimeout(200);
    const held = (await place(page)).top;
    await wrote("الفقرة 15:");
    assert.ok(Math.abs((await place(page)).top - held) < 3, `${name}: a reader above is not moved`);
    await wrote("الفقرة 20:"); // Longer than the tallest of the three screens by now.
    await page.mouse.wheel(0, 20_000); await page.waitForTimeout(200);
    await wrote("الفقرة 24:"); await settled(); await page.waitForTimeout(400);
    assert.ok((await place(page)).left < 96, `${name}: a reader at the end is kept there`);

    // A short answer is shown whole.
    await send("باختصار؟"); await wrote("يكفيان"); await settled(); await page.waitForTimeout(400);
    assert.ok((await place(page)).left < 4, `${name}: a short answer ends the thread`);
    checks.push(name);
    await context.close();
  }
  console.log(JSON.stringify(checks));
} finally { await browser.close(); }
