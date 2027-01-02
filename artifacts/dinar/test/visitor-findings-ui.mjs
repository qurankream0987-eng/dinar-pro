/** Browser driver of api-server/test/visitor-findings-browser-journey.test.ts (a visitor, never signed in). */
import { chromium } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";

const env = process.env;
const { VF_WEB: WEB, VF_API: API, VF_SHOTS: SHOTS } = env;
const report = { checks: [], pageErrors: [], externalRequests: [], failure: undefined };
const check = (name, ok, detail) => {
  report.checks.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
  if (!ok) throw new Error(`CHECK FAILED: ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
};
const allowed = new Set([new URL(WEB).host, new URL(API).host, "fonts.googleapis.com", "fonts.gstatic.com"]);
const browser = await chromium.launch({ headless: true, executablePath: env.CHROMIUM_PATH ?? env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE });
await mkdir(SHOTS, { recursive: true });
const assistant = (page) => page.locator('[data-testid^="message-assistant-"]');
const answered = (page, before) => page.waitForFunction((count) => document.querySelectorAll('[data-testid^="message-assistant-"]').length > count &&
  document.querySelector('[data-testid="button-send-ai-message"]')?.getAttribute("aria-label") === "إرسال الرسالة", before, { timeout: 60_000 });

try {
  for (const width of [390, 320, 1366]) {
    const touch = width < 600;
    const context = await browser.newContext({ baseURL: WEB, viewport: { width, height: 844 }, isMobile: touch, hasTouch: touch, locale: "ar", timezoneId: "America/New_York", deviceScaleFactor: 1 });
    await context.addCookies([{ name: "bdinar_guest_market", value: width === 390 ? "IQ" : "JO", domain: new URL(WEB).hostname, path: "/" }]);
    await context.route("**/api/**", async (route) => {
      const url = new URL(route.request().url());
      const headers = await route.request().allHeaders();
      for (const header of ["host", "origin", "referer", "content-length", "sec-fetch-site"]) delete headers[header];
      headers.origin = API;
      headers["x-forwarded-for"] = `198.51.77.${width % 250}`; // each width is its own visitor
      headers.referer = `${API}/`;
      try { await route.fulfill({ response: await route.fetch({ url: `${API}${url.pathname}${url.search}`, headers }) }); } catch { /* context closed */ }
    });
    const page = await context.newPage();
    page.on("pageerror", (error) => report.pageErrors.push(error.message));
    page.on("request", (request) => {
      if (/^https?:/u.test(request.url()) && !allowed.has(new URL(request.url()).host)) report.externalRequests.push(new URL(request.url()).host);
    });
    // Every market name the page ever shows while it loads.
    await page.addInitScript(() => {
      window.__markets = new Set();
      new MutationObserver(() => document.querySelectorAll(".market-name").forEach((node) => window.__markets.add(node.textContent))).observe(document, { childList: true, subtree: true, characterData: true });
    });
    await page.goto("/");
    const composer = page.getByTestId("input-ai-composer");
    await composer.waitFor({ timeout: 60_000 });
    if (width === 390) {
      // An old choice of a market that is not open: moved to the open one, in words.
      await page.getByText("غير مفتوح الآن").waitFor({ timeout: 20_000 });
      const { marketId } = await page.evaluate(async () => (await fetch("/api/auth/me")).json());
      check(`${width}: a closed market is left for an open one, and said`, marketId === "JO", marketId);
    }
    await composer.fill("ابحث عن سماعات");
    await page.waitForFunction(() => document.querySelector('[data-testid="button-send-ai-message"]')?.getAttribute("data-ready") === "true");
    await page.getByTestId("button-send-ai-message").click();
    await answered(page, 0);
    const third = page.locator('[data-result-index="2"]').first();
    await third.scrollIntoViewIfNeeded();
    await page.waitForTimeout(1_500); // the ad spaces ask after the results

    // Ads: at most one strip, and no product in two places on one screen.
    const strips = await page.locator('[data-testid="top-bar-sponsored"], [data-testid="conversation-ad-shelf"]').count();
    check(`${width}: one strip at most`, strips <= 1, strips);
    if (touch) {
      const main = await page.getByTestId("hero-sponsored").count();
      check(`${width}: a phone shows one paid space, the main ad or the strip`, strips + main <= 1, { strips, main });
    }
    const ads = await page.locator('[data-testid$="sponsored-card"], [data-testid="conversation-ad-shelf-card"]').evaluateAll((nodes) => nodes.filter((node) => node.getClientRects().length).map((node) => node.getAttribute("data-listing-id")).filter(Boolean));
    const results = await page.locator('[data-testid^="card-listing-"]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-testid").replace("card-listing-", "")));
    check(`${width}: no product is advertised twice or beside its own result`, new Set([...ads, ...results]).size === ads.length + results.length, { ads });

    // The card's main button is what a finger or a pointer at its middle meets; no arrow lies over any button.
    const buy = third.locator('[data-testid^="button-contact-seller-"]');
    await buy.scrollIntoViewIfNeeded();
    if (!touch) await third.hover();
    const covered = await page.evaluate(() => {
      const arrows = [...document.querySelectorAll(".ai-carousel-arrow")].map((node) => node.getBoundingClientRect()).filter((box) => box.width);
      return [...document.querySelectorAll(".ai-result-item")].some((node) => { const box = node.getBoundingClientRect(); return arrows.some((arrow) => arrow.left < box.right && box.left < arrow.right && arrow.top < box.bottom && box.top < arrow.bottom); });
    });
    check(`${width}: no arrow covers a card`, !covered);
    // The nearest five first; the rest behind one button, with their own numbers.
    const organic = () => page.locator('[data-testid^="card-ai-result-"]').evaluateAll((nodes) => nodes.filter((node) => !node.closest(".ai-results-ad-unit")).length);
    const shownFirst = await organic();
    const rest = page.getByTestId("button-all-results").first();
    if (await rest.count()) {
      check(`${width}: five results first`, shownFirst === 5, shownFirst);
      const more = Number((await rest.innerText()).match(/\d+/u)[0]);
      await rest.click();
      const all = await organic();
      check(`${width}: the button shows the rest`, all === 5 + more && (await page.getByTestId("button-all-results").count()) === 0, { all, more });
    } else check(`${width}: a short list needs no button`, shownFirst <= 6, shownFirst);
    await page.screenshot({ path: `${SHOTS}/${width}-results.png` });

    if (width !== 390) check(`${width}: no other market's name flashes first`, await page.evaluate(() => ![...window.__markets].includes("الكويت")), await page.evaluate(() => [...window.__markets]));
    const panel = page.getByTestId("search-context-panel");
    const panels = await panel.count();
    /** The newest answer is on screen without a scroll of the person's own. */
    const followed = async (name) => {
      await page.waitForTimeout(1_500);
      const seen = await page.evaluate(() => {
        const log = document.querySelector('[role="log"]').getBoundingClientRect();
        const last = [...document.querySelectorAll('[data-testid^="message-assistant-"]')].at(-1).getBoundingClientRect();
        return { shown: Math.round(Math.min(last.bottom, log.bottom) - Math.max(last.top, log.top)), needed: Math.min(120, Math.round(last.height)) };
      });
      check(`${width}: ${name}: the new answer is on screen`, seen.shown >= seen.needed, seen);
    };
    // Buying result 3: the sign-in card, and the same again.
    for (const press of [1, 2]) {
      const before = await assistant(page).count();
      await page.locator('[data-result-index="2"] [data-testid^="button-contact-seller-"]').first().click();
      await answered(page, before);
      const reply = await assistant(page).last().innerText();
      check(`${width}: press ${press} asks to sign in, no new search`, /دخول|حساب/u.test(reply) && (await assistant(page).last().locator('[data-testid^="card-listing-"]').count()) === 0, reply.slice(0, 160));
    }
    check(`${width}: the results beside the conversation stay while the sign-in card asks`, (await panel.count()) === panels, panels);
    await followed("sign-in card");
    // The form is the sign-up, on Jordan whatever the device's clock says.
    const form = assistant(page).last();
    await form.getByRole("heading", { name: "أنشئ حسابك" }).waitFor({ timeout: 20_000 });
    check(`${width}: sign-up starts from Jordan`, (await form.innerText()).includes("+962"));
    check(`${width}: no «welcome back» to a visitor`, !(await page.locator("body").innerText()).includes("بعودتك"));

    // A newer search: the first cards keep their buy button, and it buys their own product.
    const say = async (text) => {
      const before = await assistant(page).count();
      await composer.fill(text);
      await page.waitForFunction(() => document.querySelector('[data-testid="button-send-ai-message"]')?.getAttribute("data-ready") === "true");
      await page.getByTestId("button-send-ai-message").click();
      await answered(page, before);
    };
    const firstCards = page.locator('[data-testid^="ai-results-"], [data-testid^="message-assistant-"]').first();
    const wanted = (await page.locator('[data-result-index="1"]').first().getAttribute("aria-label")).replace(/^النتيجة \d+: /u, "");
    await say("بدور على كاميرا");
    const old = firstCards.locator('[data-result-index="1"] [data-testid^="button-contact-seller-"]').first();
    check(`${width}: an earlier card keeps its buy button`, (await old.count()) === 1);
    const beforeOld = await assistant(page).count();
    await old.click();
    await answered(page, beforeOld);
    await followed("buying from an earlier card");
    const answer = await assistant(page).last().innerText();
    check(`${width}: it buys its own product`, answer.includes(wanted), { wanted, answer: answer.slice(0, 200) });
    // Details of an earlier card: buying and offering are there, and nothing says no payment was set.
    await firstCards.locator('[data-result-index="1"] [data-testid^="button-open-result-"]').first().click();
    await firstCards.getByTestId("button-direct-order").waitFor({ timeout: 20_000 });
    check(`${width}: details say how paying works`, !(await firstCards.innerText()).includes("لم يحدد البائع طريقة الدفع"));
    const beforeOffer = await assistant(page).count();
    await firstCards.getByTestId("button-make-offer").click();
    await answered(page, beforeOffer);
    await followed("an offer from the details");
    const offered = await assistant(page).last().innerText();
    check(`${width}: «قدّم عرض سعر» is an offer, not a search`, /عرض السعر/u.test(offered) && (await assistant(page).last().locator('[data-testid^="card-listing-"]').count()) === 0, offered.slice(0, 200));
    const spaces = await page.locator('[data-testid="hero-sponsored"], [data-testid="top-bar-sponsored"], [data-testid="conversation-ad-shelf"]').count();
    check(`${width}: one paid space in the conversation`, spaces <= 1, spaces);
    await page.waitForTimeout(600); // the picture's own fade-in
    const blank = await page.locator('.ai-result-item img').evaluateAll((nodes) => nodes.filter((node) => node.complete && node.naturalWidth && getComputedStyle(node).opacity === "0").length);
    check(`${width}: a loaded picture is visible`, blank === 0, blank);
    check(`${width}: no horizontal scroll`, await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1));

    // Another market: open the list, tap the market; the conversation stays.
    const said = await page.locator('[data-testid^="message-user-"]').count();
    const chip = page.getByTestId("button-market").first();
    if (width < 1024) await page.getByTestId("button-toggle-conversation-history").click();
    await chip.click();
    await page.getByTestId("button-market-KW").click();
    await page.waitForFunction(() => !document.querySelector('[data-testid="button-market-KW"]'), undefined, { timeout: 20_000 });
    await page.waitForTimeout(1_000);
    check(`${width}: the conversation stays after changing market`, said > 0 && (await page.locator('[data-testid^="message-user-"]').count()) === said, said);
    await page.screenshot({ path: `${SHOTS}/${width}-market.png` });

    // A policy: its own name on the tab, and a page to read without the earlier site menu.
    await page.goto("/policies/disputes-refunds");
    const heading = page.locator("article h1");
    await heading.waitFor({ timeout: 20_000 });
    const named = (await heading.innerText()).trim();
    check(`${width}: the tab names the policy`, (await page.title()).startsWith(named), await page.title());
    check(`${width}: a policy page has no site menu`, !/استكشف/u.test(await page.locator("body").innerText()));
    await page.screenshot({ path: `${SHOTS}/${width}-policy.png` });
    await page.goto("/policies");
    await page.getByText("ما لا يُسمح بعرضه في جاسم").first().waitFor({ timeout: 20_000 });
    check(`${width}: the policies say the site's name`, !/في بدينار/u.test(await page.locator("body").innerText()));

    if (width === 1366) {
      // Signing in keeps the visitor's search card, after a reload too.
      await context.clearCookies();
      await page.evaluate(() => sessionStorage.clear());
      await context.addCookies([{ name: "bdinar_guest_market", value: "JO", domain: new URL(WEB).hostname, path: "/" }]);
      await page.goto("/");
      await composer.waitFor({ timeout: 60_000 });
      await composer.fill("ابحث عن سماعات");
      await page.waitForFunction(() => document.querySelector('[data-testid="button-send-ai-message"]')?.getAttribute("data-ready") === "true");
      await page.getByTestId("button-send-ai-message").click();
      await page.locator('[data-result-index="1"]').first().waitFor({ timeout: 60_000 });
      const [name, value] = env.VF_ACCOUNT.split("=");
      await context.addCookies([{ name, value, domain: new URL(WEB).hostname, path: "/" }]);
      for (const step of ["signing in", "a reload"]) {
        await page.goto("/");
        await page.getByText("ابحث عن سماعات").first().waitFor({ timeout: 60_000 });
        await page.waitForTimeout(3_000);
        if (step === "a reload" && !(await page.locator('[data-testid^="message-user-"]').count())) await page.getByText("ابحث عن سماعات").first().click();
        const card = await page.locator('[data-result-index="0"]').first().waitFor({ timeout: 20_000 }).then(() => true, () => false);
        await page.screenshot({ path: `${SHOTS}/${width}-${step.replace(/ /gu, "-")}.png` });
        check(`${width}: the search card is there after ${step}`, card);
      }
    }
    await context.close();
  }
} catch (error) {
  report.failure = String(error?.message ?? error).slice(0, 1500);
}
await browser.close();
await writeFile(env.VF_REPORT, JSON.stringify(report));
