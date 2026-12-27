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

    // Left alone, the newest words stay in view all the way, and the thread glides: no frame is a jump.
    const watch = () => page.evaluate(() => {
      const thread = document.querySelector('[data-testid="conversation-thread"]');
      const seen = window.__seen = { behind: 0, step: 0, back: 0, frames: 0, on: true };
      let top = thread.scrollTop;
      const look = () => {
        if (!seen.on) return;
        seen.behind = Math.max(seen.behind, thread.scrollHeight - thread.clientHeight - thread.scrollTop);
        seen.step = Math.max(seen.step, thread.scrollTop - top); seen.back = Math.max(seen.back, top - thread.scrollTop);
        top = thread.scrollTop; seen.frames++; requestAnimationFrame(look);
      };
      requestAnimationFrame(look);
    });
    const watched = () => page.evaluate(() => { window.__seen.on = false; return window.__seen; });
    await send("كيف أبدأ مكتبة في البيت؟");
    await wrote("الفقرة 6:"); await watch(); await wrote("الفقرة 20:");
    const seen = await watched();
    assert.equal(await state(), "streaming");
    assert.ok(seen.behind < 200, `${name}: the words stay in view (${JSON.stringify(seen)})`);
    assert.ok(seen.step < 90 && seen.back < 3, `${name}: it glides down (${JSON.stringify(seen)})`);
    await wrote("الفقرة 24:"); await settled(); await page.waitForTimeout(700);
    let at = await place(page);
    assert.ok(at.left < 4, `${name}: the answer ends in view (${at.left})`);
    assert.ok(at.stripEnds !== null && at.stripEnds >= 0, `${name}: the strip ends above the thread (${at.stripEnds})`);
    if (shots) await page.screenshot({ path: `${shots}/scroll-${name}.png` });

    // A tap or a focus in the thread while it is written is not a wish to stay behind.
    await send("وكيف أرتب الكتب؟");
    await wrote("الفقرة 8:");
    await page.getByTestId("conversation-thread").focus();
    await wrote("الفقرة 14:"); await page.waitForTimeout(300);
    assert.ok((await place(page)).left < 200, `${name}: still followed after a focus`);
    await settled();

    // By hand: up stays where it was put; down to the end is followed.
    await send("وماذا عن الإضاءة؟");
    await wrote("الفقرة 12:");
    const box = await page.getByTestId("conversation-thread").boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, -300); await page.waitForTimeout(200);
    const held = (await place(page)).top;
    await wrote("الفقرة 15:");
    assert.ok(Math.abs((await place(page)).top - held) < 3, `${name}: a reader above is not moved`);
    await page.getByTestId("button-return-to-latest").waitFor();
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
