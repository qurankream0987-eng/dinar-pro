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

  // Everything waits at once on a phone: one line, no ad under it, the rest behind «+N», most of the screen for the thread.
  {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "ar" });
    const [key, ...value] = cookie.split("=");
    await context.addCookies([{ name: key, value: value.join("="), url: web }]);
    const page = await context.newPage();
    const answer = (path, json) => page.route(path, (route) => route.fulfill({ json }));
    await answer("**/api/negotiations/awaiting", { count: 1, latest: { title: "دراجة", role: "SELLER", amount: "80 JOD" } });
    await answer("**/api/direct-orders/awaiting", { count: 1, accepted: false, confirm: false, latest: { id: "o1", title: "طاولة" } });
    await answer("**/api/push/updates*", { count: 2, items: [{ id: "u1", title: "ردّ على عرضك", link: "/ai" }, { id: "u2", title: "رسالة", link: "/ai" }] });
    await answer("**/api/ads/placements?*", { cards: [{ campaignId: "c1", listingId: "l1", title: "طاولة", price: "20.000", currency: "JOD", city: null, imagePath: null, sellerName: "متجر", label: "إعلان ممول", path: "/listings/l1" }] });
    await page.goto(web, { waitUntil: "domcontentloaded" });
    const composer = page.getByTestId("input-ai-composer");
    await composer.waitFor({ timeout: 60_000 });
    await composer.fill("باختصار؟"); await page.getByTestId("button-send-ai-message").click();
    await page.locator('[data-testid^="message-assistant-"]').getByText("يكفيان").first().waitFor({ timeout: 60_000 });
    const shown = (id) => page.locator(`[data-testid="${id}"]:visible`).count();
    await page.getByTestId("notice-more").waitFor({ timeout: 20_000 });
    assert.equal(await shown("offer-strip"), 1);
    const orders = await page.getByTestId("new-order-strip").count();
    for (const id of ["new-order-strip", "chat-updates-summary-card", "chat-push-prompt-card", "top-bar-sponsored", "conversation-ad-shelf", "jassim-bird-sky"]) assert.equal(await shown(id), 0, `${id} waits its turn`);
    const thread = await page.getByTestId("conversation-thread").boundingBox();
    assert.ok(thread.height > 844 * 0.6, `the thread keeps the screen (${thread.height})`);
    if (shots) await page.screenshot({ path: `${shots}/crowded.png` });
    await page.getByTestId("notice-more").click();
    assert.equal(await shown("new-order-strip"), orders, "«+N» opens the rest");
    if (shots) await page.screenshot({ path: `${shots}/crowded-open.png` });
    await page.getByTestId("notice-more").click();
    assert.equal(await shown("new-order-strip"), 0);
    checks.push("one line at a time");
    await context.close();
  }

  // Two panels on a desktop, one on a phone. Each turns by itself every 30 s, by its arrows on a desktop, and by a swipe on a phone; a swipe opens nothing.
  for (const [name, width, height] of [["phone", 390, 844], ["desktop", 1440, 900]]) {
    const context = await browser.newContext({ viewport: { width, height }, isMobile: name === "phone", hasTouch: name === "phone", locale: "ar" });
    const page = await context.newPage();
    const cards = [1, 2, 3, 4, 5].map((n) => ({ slot: n, kind: "LISTING", promotionId: `c${n}`, listingId: `p${n}`, title: `منتج ${n}`, price: n % 2 ? "12500.000" : "20.000", currency: "JOD", city: "عمان", imagePath: "/brand/jassimai-favicon.png", sellerName: "متجر", label: "إعلان ممول", path: `/listings/p${n}` }));
    await page.route("**/api/ads/placements?*", (route) => route.fulfill({ json: { cards: new URL(route.request().url()).searchParams.get("slot") === "HERO" ? cards : [] } }));
    await page.route("**/api/jassim-bird/guest", (route) => route.fulfill({ json: { status: "NONE", reason: "NO_CAMPAIGN" } }));
    const seen = [];
    await page.route("**/api/ads/placements/impression", (route) => { seen.push(route.request().postDataJSON().promotionId); return route.fulfill({ json: { ok: true } }); });
    await page.clock.install();
    await page.goto(web, { waitUntil: "domcontentloaded" });
    const banner = page.getByTestId("hero-sponsored");
    await banner.waitFor({ timeout: 60_000 });
    const now = () => page.getByTestId("hero-sponsored-card").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-listing-id")).join());
    const turned = (ids) => page.waitForFunction((want) => [...document.querySelectorAll('[data-testid="hero-sponsored-card"]')].map((node) => node.getAttribute("data-listing-id")).join() === want, ids, { timeout: 9_000 });
    const first = name === "phone" ? "p1" : "p1,p2";
    assert.equal(await now(), first);
    await page.waitForTimeout(2_500); // seen for a second
    await page.clock.fastForward(20_000);
    assert.equal(await now(), first, `${name}: an ad keeps its place for 30 seconds`);
    await page.clock.fastForward(10_000);
    await turned(name === "phone" ? "p2" : "p3,p4");
    assert.deepEqual([...seen].sort(), name === "phone" ? ["c1"] : ["c1", "c2"], `${name}: five ads arrived, only what was on the screen is a view`);
    const box = await banner.boundingBox();
    assert.ok(box.height <= height * (name === "phone" ? 0.14 : 0.17), `${name}: a low banner (${box.height})`);
    if (shots) await page.screenshot({ path: `${shots}/banner-${name}.png` });
    if (name === "phone") {
      const touch = await context.newCDPSession(page);
      const swipe = async (dx) => {
        const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
        await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        for (const part of [0.4, 0.8, 1]) await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + dx * part, y }] });
        await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      };
      await swipe(120); await turned("p3"); await swipe(120); await turned("p4"); await swipe(-120); await turned("p3");
      assert.equal(await page.getByTestId("sponsored-product").count(), 0, "a swipe opens nothing");
      // Chromium itself makes no click of a touch that lands about 150 ms after a swipe.
      await page.waitForTimeout(500);
      // A click with no touch before it, as a mouse or a screen reader makes.
      await page.getByTestId("hero-sponsored-card").click();
      await page.getByTestId("sponsored-product").waitFor({ timeout: 10_000 });
    } else {
      const panels = await page.getByTestId("hero-sponsored-panel").evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()));
      assert.equal(panels.length, 2);
      assert.ok(Math.abs(panels[0].width - panels[1].width) <= 1 && panels[0].top === panels[1].top && panels[1].right < panels[0].left, "side by side, the first on the right");
      const [right, left] = [0, 1].map((n) => page.getByTestId("hero-sponsored-panel").nth(n));
      // Each panel moves alone, among its own ads.
      await right.getByLabel("الإعلان التالي").click(); await turned("p5,p4");
      await right.getByLabel("الإعلان السابق").click(); await turned("p3,p4");
      await left.getByLabel("الإعلان السابق").click(); await turned("p3,p2");
      assert.ok(!seen.includes("c5"), "an ad passed over at once is not a view");
      for (const [w, count] of [[1280, 2], [1279, 1], [1024, 1]]) {
        await page.setViewportSize({ width: w, height });
        await page.waitForFunction((want) => document.querySelectorAll('[data-testid="hero-sponsored-panel"]').length === want, count, { timeout: 5_000 });
        await page.waitForTimeout(600);
        if (shots) await page.screenshot({ path: `${shots}/banner-${w}.png` });
        const free = await page.getByTestId("hero-sponsored-panel").evaluateAll((nodes) => nodes.every((node) => {
          const at = (name) => node.querySelector(name).getBoundingClientRect();
          return at(".ad-banner__cta").left >= at(".ad-banner__image").right && at(".ad-banner__price").right <= at(".is-back").left && at(".ad-banner__image").left >= at(".is-next").right;
        }));
        assert.ok(free, `${w}: the price, the button, the picture and the arrows never lie over each other`);
      }
    }
    checks.push(`banner ${name}`);
    await context.close();
  }
  console.log(JSON.stringify(checks));
} finally { await browser.close(); }
