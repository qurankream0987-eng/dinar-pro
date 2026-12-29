/**
 * Jassim Bird — browser driver (run by api-server/test/jassim-bird-browser-journey.test.ts).
 * Real Chromium against the Vite web app and the real API on a disposable database. No provider,
 * no network beyond the two local hosts, no money.
 */
import { chromium } from "@playwright/test";
import { writeFile, mkdir } from "node:fs/promises";

const env = process.env;
const WEB = env.JB_WEB;
const API = env.JB_API;
const SHOTS = env.JB_SHOTS;
const F = JSON.parse(env.JB_FIXTURE);
const report = { checks: [], pageErrors: [], consoleErrors: [], externalRequests: [], screenshots: [], birdRequestsByVisitor: 0, failure: undefined };
const check = (name, ok, detail) => {
  report.checks.push({ name, ok: Boolean(ok), ...(detail === undefined ? {} : { detail }) });
  if (!ok) throw new Error(`CHECK FAILED: ${name}${detail === undefined ? "" : ` — ${JSON.stringify(detail)}`}`);
};
const allowed = new Set([new URL(WEB).host, new URL(API).host, "fonts.googleapis.com", "fonts.gstatic.com", "images.example.test"]);
const browser = await chromium.launch({ headless: true, executablePath: env.CHROMIUM_PATH ?? env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE });
const MOBILE = { width: 390, height: 844 };
let lastPage;
const DESKTOP = { width: 1440, height: 900 };

// Requests a page is expected to see fail (a check that the page copes); their console line is not an error.
const expectedFailures = new Set();
async function open(actor, viewport, { reducedMotion = "no-preference", visitor = false, clockAheadMs = 0, fakeCamera = false } = {}) {
  const context = await browser.newContext({ baseURL: WEB, viewport, acceptDownloads: true, isMobile: viewport.width < 600, hasTouch: viewport.width < 600, locale: "ar", deviceScaleFactor: 2, reducedMotion });
  const counts = { current: 0 };
  // A device clock ahead of the server: every Date in the page reads that much later.
  if (clockAheadMs)
    await context.addInitScript((shift) => {
      const Real = Date;
      class Ahead extends Real {
        constructor(...args) { if (args.length) super(...args); else super(Real.now() + shift); }
        static now() { return Real.now() + shift; }
      }
      globalThis.Date = Ahead;
    }, clockAheadMs);
  // A camera that takes a moment to open (the permission prompt), and a QR reader that finds nothing.
  // Every stream it hands out is kept, so the test can see which ones were never released.
  if (fakeCamera)
    await context.addInitScript(() => {
      const opened = [];
      window.__cameraStreams = opened;
      window.BarcodeDetector = class { async detect() { return []; } };
      const getUserMedia = () => new Promise((resolve) => setTimeout(() => {
        const canvas = document.createElement("canvas");
        canvas.width = 2;
        canvas.height = 2;
        canvas.getContext("2d").fillRect(0, 0, 2, 2);
        const stream = canvas.captureStream(1);
        opened.push(stream);
        resolve(stream);
      }, 400));
      Object.defineProperty(navigator, "mediaDevices", { value: { getUserMedia }, configurable: true });
    });
  if (!visitor) {
    const conversationId = await newConversation(actor);
    await context.addInitScript(({ conversationId: id, userId }) => localStorage.setItem(`dinar-conversation:${userId}:JO`, id), { conversationId, userId: actor.id });
    const split = actor.cookie.indexOf("=");
    await context.addCookies([{ name: actor.cookie.slice(0, split), value: actor.cookie.slice(split + 1), domain: new URL(WEB).hostname, path: "/", httpOnly: true, sameSite: "Lax", secure: false }]);
  }
  await context.route("**/api/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (visitor && url.pathname.startsWith("/api/jassim-bird")) report.birdRequestsByVisitor += 1;
    if (url.pathname === "/api/jassim-bird/current") counts.current += 1;
    const headers = await request.allHeaders();
    for (const header of ["host", "origin", "referer", "content-length", "sec-fetch-site"]) delete headers[header];
    headers.origin = API;
    headers.referer = `${API}/`;
    try { await route.fulfill({ response: await route.fetch({ url: `${API}${url.pathname}${url.search}`, headers }) }); } catch { /* context closed mid-request */ }
  });
  const page = await context.newPage();
  lastPage = page;
  page.on("pageerror", (error) => report.pageErrors.push(error.message));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    // A 404 from the ended-round read is an expected answer, not an error in the page.
    if (/Failed to load resource: the server responded with a status of 404/.test(text)) return;
    if (/Failed to load resource/.test(text) && [...expectedFailures].some((part) => (message.location()?.url ?? "").includes(part))) return;
    report.consoleErrors.push(text.slice(0, 400));
  });
  page.on("request", (request) => {
    const host = new URL(request.url()).host;
    if (!allowed.has(host) && !request.url().startsWith("data:") && !request.url().startsWith("blob:")) report.externalRequests.push(host);
  });
  await page.goto("/");
  await page.getByTestId("input-ai-composer").waitFor({ timeout: 60_000 });
  return { context, page, counts };
}
async function newConversation(actor) {
  const r = await fetch(`${API}/api/ai/conversations`, { method: "POST", headers: { "content-type": "application/json", cookie: actor.cookie, origin: API }, body: "{}" });
  return (await r.json()).id;
}
const assistant = (page) => page.locator('[data-testid^="message-assistant-"]');
async function settle(page) { await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); }
async function waitTurn(page, before) {
  await page.waitForFunction((count) => document.querySelectorAll('[data-testid^="message-assistant-"]').length > count &&
    document.querySelector('[data-testid="button-send-ai-message"]')?.getAttribute("aria-label") === "إرسال الرسالة", before, { timeout: 60_000 });
  await settle(page);
}
async function send(page, text) {
  const before = await assistant(page).count();
  const enabled = () => page.waitForFunction(() => document.querySelector('[data-testid="button-send-ai-message"]')?.getAttribute("data-ready") === "true", undefined, { timeout: 5_000 }).then(() => true, () => false);
  for (let attempt = 0; attempt < 4; attempt++) {
    await page.getByTestId("input-ai-composer").fill("");
    await page.getByTestId("input-ai-composer").fill(text);
    if (await enabled()) break;
  }
  await page.getByTestId("button-send-ai-message").click();
  await waitTurn(page, before);
  return assistant(page).last();
}
async function click(page, locator) {
  const before = await assistant(page).count();
  await locator.click();
  await waitTurn(page, before);
  return assistant(page).last();
}
const noOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
const shot = async (page, name) => { await mkdir(SHOTS, { recursive: true }); const path = `${SHOTS}/${name}.png`; await page.screenshot({ path, fullPage: false }); report.screenshots.push(path); };
const overlaps = (a, b) => a && b && a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const animationOf = (locator) => locator.evaluate((el) => getComputedStyle(el).animationName);

/** The strip is shown, labelled, identifies the advertiser, leaks no answer and covers nothing. */
async function openBird(page, label) {
  const sky = page.getByTestId("jassim-bird-sky");
  await sky.waitFor({ timeout: 30_000 });
  check(`${label}: the bird flies with the advertiser's line in its cloud`, (await sky.getByTestId("jassim-bird-invite").innerText()).trim() === `${F.advertiser} يحضّر لك مفاجأة!`, await sky.innerText());
  check(`${label}: the flying bird is labelled`, (await sky.getByTestId("jassim-bird-sponsored").innerText()).trim() === "مُموَّل");
  check(`${label}: no question or prize before the tap`, (await page.getByTestId("jassim-bird-question").count()) === 0 && !(await sky.innerText()).includes(F.prompt));
  await page.waitForTimeout(3_300); // the flight in, and the cloud
  const [band, fly, hide, composer] = await Promise.all([sky.boundingBox(), sky.getByTestId("jassim-bird-open").boundingBox(), sky.getByTestId("jassim-bird-dismiss").boundingBox(), page.getByTestId("input-ai-composer").boundingBox()]);
  check(`${label}: the bird stays in its own band`, fly.x >= -1 && fly.x + fly.width <= page.viewportSize().width + 1 && fly.y >= band.y - 8 && fly.y + fly.height <= band.y + band.height + 8, { band, fly });
  check(`${label}: the flying bird covers no control`, !overlaps(band, composer) && !overlaps(fly, hide), { fly, hide, composer });
  const thread = page.getByTestId("conversation-thread");
  if (await thread.count()) check(`${label}: the flying bird covers no message`, !overlaps(band, await thread.boundingBox()));
  check(`${label}: no horizontal overflow in flight`, await noOverflow(page));
  await shot(page, `bird-flying-${label.replace(/ /g, "-")}`);
  // Pointing at the bird holds it still, so a moving bird is as easy to tap as a still one.
  const now = await sky.getByTestId("jassim-bird-open").boundingBox();
  await page.mouse.move(now.x + now.width / 2, now.y + 40);
  await sky.getByTestId("jassim-bird-open").click();
}

async function checkStrip(page, label) {
  await openBird(page, label);
  const strip = page.getByTestId("jassim-bird-strip");
  await strip.waitFor({ timeout: 30_000 });
  check(`${label}: sponsored label`, ((await strip.getByTestId("jassim-bird-sponsored").innerText()).trim()) === "مُموَّل");
  check(`${label}: advertiser named`, (await strip.getByTestId("jassim-bird-advertiser").innerText()).includes(F.advertiser), await strip.getByTestId("jassim-bird-advertiser").innerText());
  check(`${label}: message from the campaign`, (await strip.getByTestId("jassim-bird-message").innerText()).includes(F.productTitle));
  check(`${label}: question shown`, (await strip.getByTestId("jassim-bird-question").innerText()).includes(F.prompt));
  const timer = (await strip.getByTestId("jassim-bird-timer").innerText()).trim();
  const seconds = timer.includes(":") ? Number(timer.split(":")[0]) * 60 + Number(timer.split(":")[1]) : Number(timer);
  check(`${label}: a full 60 seconds from the tap`, seconds >= 57 && seconds <= 60, timer);
  check(`${label}: the accepted answer is nowhere on the page`, !(await page.content()).includes(F.answer));
  check(`${label}: RTL`, (await strip.evaluate((el) => getComputedStyle(el).direction)) === "rtl");
  check(`${label}: no sound element`, (await page.locator("audio").count()) === 0);
  const composer = await page.getByTestId("input-ai-composer").boundingBox();
  const send = await page.getByTestId("button-send-ai-message").boundingBox();
  const box = await strip.boundingBox();
  check(`${label}: never covers the composer or send button`, !overlaps(box, composer) && !overlaps(box, send), { box, composer });
  check(`${label}: no horizontal overflow`, await noOverflow(page));
  check(`${label}: falcon drawn`, (await strip.locator("svg.jb-falcon").count()) === 1);
  return strip;
}

/** The ways in, with DINAR_BIRD_ON_REQUEST on: the home chip, the sidebar, the hub card and a listing's own button. */
async function ways() {
  for (const [name, viewport] of [["phone", MOBILE], ["desktop", DESKTOP]]) {
    const { context, page } = await open(F.player[name], viewport);
    const chip = page.getByTestId('button-prompt-العب واربح');
    await chip.waitFor({ timeout: 60_000 });
    await page.waitForTimeout(3_000); // the opening splash
    await shot(page, `bird-ways-home-${name}`);
    check(`${name}: the home screen offers the bird and fits`, await noOverflow(page));
    if (viewport.width < 600) await page.getByRole("button", { name: "فتح الشريط الجانبي" }).first().click();
    const entry = page.getByTestId("nav-jassim-bird");
    await entry.waitFor({ timeout: 15_000 });
    await shot(page, `bird-ways-sidebar-${name}`);
    await entry.click();
    const hub = page.getByTestId("jassim-bird-hub");
    await hub.waitFor({ timeout: 30_000 });
    check(`${name}: the hub has three ways`, (await hub.getByRole("button").count()) === 3);
    await shot(page, `bird-ways-hub-${name}`);
    const round = await click(page, hub.getByTestId("jassim-bird-hub-play"));
    await round.getByTestId("jassim-bird-card-play").waitFor({ timeout: 15_000 });
    check(`${name}: «العب واربح» opens a round`, true);
    // A reply that explains promoting carries the bird's button: blue by day, gold by night; one tap starts it.
    check(`${name}: no button under a round`, (await round.getByTestId("jassim-bird-reply-button").count()) === 0);
    const explained = await send(page, "أريد جاسم الطائر");
    const call = explained.getByTestId("jassim-bird-reply-button");
    await call.waitFor({ timeout: 15_000 });
    const colours = {};
    for (const look of ["light", "dark"]) {
      await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), look === "dark");
      await call.scrollIntoViewIfNeeded();
      colours[look] = await call.evaluate((el) => getComputedStyle(el).backgroundImage);
      await shot(page, `bird-reply-button-${look}-${name}`);
    }
    check(`${name}: the reply's button is blue by day and gold by night`, colours.light.includes("rgb(28, 116, 232)") && colours.dark.includes("rgb(255, 217, 119)"), colours);
    check(`${name}: the reply's button fits`, (await call.boundingBox()).height >= 44 && (await noOverflow(page)));
    const started = await click(page, call);
    check(`${name}: one tap starts promoting`, /انشر منتجك أولًا/u.test(await started.innerText()), await started.innerText());
    await context.close();
  }
  const { context, page } = await open(F.seller, MOBILE);
  const mine = await send(page, "اعرض إعلاناتي");
  const promote = mine.getByTestId("jassim-bird-promote").first();
  await promote.waitFor({ timeout: 30_000 });
  await promote.scrollIntoViewIfNeeded();
  check("seller: my listings fit with the bird's button", await noOverflow(page));
  await shot(page, "bird-ways-my-listings-phone");
  const card = await click(page, promote);
  const merchant = card.getByTestId("jassim-bird-merchant-card");
  await merchant.waitFor({ timeout: 15_000 });
  check("seller: one press prepares the campaign, unpaid", (await merchant.getByTestId("jassim-bird-status").getAttribute("data-status")) === "DRAFT");
  check("seller: nothing is left to ask", (await merchant.getByTestId("jassim-bird-missing").count()) === 0);
  await shot(page, "bird-ready-card-phone");
  await merchant.getByTestId("jassim-bird-edit-winners").click();
  await merchant.getByTestId("jassim-bird-edit-value").fill("9");
  await shot(page, "bird-ready-card-edit-phone");
  const changed = (await click(page, merchant.getByTestId("jassim-bird-edit-save"))).getByTestId("jassim-bird-merchant-card");
  await changed.waitFor({ timeout: 15_000 });
  check("seller: one term changes from the card", (await changed.innerText()).includes("0 من 9"), await changed.innerText());
  check("seller: the ready card fits", await noOverflow(page));
  await context.close();
}

/** With DINAR_BIRD_WINNER_PRICE: the seller sets the winner's price on the card, and a winner buys at it once. */
async function winnerPrice() {
  {
    const { context, page } = await open(F.seller, MOBILE);
    const card = (await send(page, `روّج بالطائر لإعلاني «${F.draftTitle}»`)).getByTestId("jassim-bird-merchant-card");
    await card.waitFor({ timeout: 15_000 });
    await card.getByTestId("jassim-bird-edit-reward").click();
    await card.getByTestId("jassim-bird-winner-price").click();
    await card.getByTestId("jassim-bird-winner-price-value").fill("١٫٥");
    await card.getByTestId("jassim-bird-winner-price-value").scrollIntoViewIfNeeded();
    await shot(page, "bird-winner-price-edit-phone");
    check("winner price: the field fits", await noOverflow(page));
    const changed = (await click(page, card.getByTestId("jassim-bird-edit-save"))).getByTestId("jassim-bird-merchant-card");
    await changed.waitFor({ timeout: 15_000 });
    check("winner price: the card shows it", (await changed.innerText()).includes(`${F.draftTitle} بسعر 1.500`), await changed.innerText());
    await shot(page, "bird-winner-price-card-phone");
    await context.close();
  }
  const { context, page } = await open(F.buyer, MOBILE);
  const rewards = await send(page, "جوائزي");
  await rewards.getByTestId("jassim-bird-open-reward").first().click();
  const buy = page.getByTestId("jassim-bird-buy");
  await buy.waitFor({ timeout: 15_000 });
  await page.waitForTimeout(500);
  await shot(page, "bird-winner-price-pass-phone");
  check("winner price: the prize names the price", (await buy.innerText()).includes("1.000"), await buy.innerText());
  await buy.click();
  const sheet = page.getByTestId("jassim-bird-reward-pass");
  const place = sheet.locator('[data-testid="direct-order-submit"], button[type="submit"]').first();
  await place.waitFor({ timeout: 15_000 });
  await page.waitForTimeout(500);
  await shot(page, "bird-winner-price-order-phone");
  const words = await sheet.innerText();
  check("winner price: the order card is at the winner's price", words.includes("1.000") && !words.includes("25.000"), words);
  check("winner price: the order card fits", await noOverflow(page));
  await context.close();
}

try {
  if (F.ways) await ways();
  else if (F.winnerPrice) await winnerPrice();
  else {
  // 1. A visitor asks once whether a guest teaser is on (DINAR_BIRD_ON_REQUEST, off here) and sees no bird.
  {
    const { context, page } = await open(null, MOBILE, { visitor: true });
    await page.waitForTimeout(3_000);
    check("visitor: no bird", (await page.locator('[data-testid="jassim-bird-strip"], [data-testid="jassim-bird-sky"]').count()) === 0);
    check("visitor: one availability read, never repeated", report.birdRequestsByVisitor === 1, report.birdRequestsByVisitor);
    await context.close();
  }

  // 2. Wrong answer on mobile: fixed message, the bird leaves, the cooldown holds after a reload.
  {
    const { context, page } = await open(F.wrong, MOBILE);
    const strip = await checkStrip(page, "mobile");
    check("mobile: wings flap when motion is allowed", (await animationOf(strip.locator(".jb-wing").first())) !== "none");
    await shot(page, "bird-strip-mobile");
    await strip.getByTestId("jassim-bird-answer").fill(F.wrongAnswer);
    await strip.getByTestId("jassim-bird-submit").click();
    const outcome = strip.getByTestId("jassim-bird-outcome");
    await outcome.waitFor({ timeout: 15_000 });
    check("mobile: wrong answer message", (await outcome.innerText()).includes(F.wrongMessage), await outcome.innerText());
    check("mobile: wrong outcome", (await outcome.getAttribute("data-outcome")) === "WRONG");
    await shot(page, "bird-wrong-mobile");
    await page.getByTestId("jassim-bird-strip").waitFor({ state: "detached", timeout: 15_000 });
    check("mobile: the bird left after the answer", (await page.locator('[data-testid="jassim-bird-strip"], [data-testid="jassim-bird-sky"]').count()) === 0);
    await page.reload();
    await page.getByTestId("input-ai-composer").waitFor({ timeout: 60_000 });
    await page.waitForTimeout(2_000);
    check("mobile: cooldown holds after reload", (await page.locator('[data-testid="jassim-bird-strip"], [data-testid="jassim-bird-sky"]').count()) === 0);

    // A campaign this user has already played is not offered again.
    const replay = await send(page, "أريد حملة جاسم الطائر");
    check("mobile: a played campaign is not offered again", (await replay.getByTestId("jassim-bird-campaign-1").count()) === 0, await replay.innerText());
    check("mobile: no horizontal overflow in chat", await noOverflow(page));
    await context.close();
  }

  // 4. Dismiss: the bird closes and does not come back on reload.
  {
    const { context, page } = await open(F.dismiss, MOBILE);
    const strip = await checkStrip(page, "dismiss");
    await strip.getByTestId("jassim-bird-dismiss").click();
    check("dismiss: closed", (await page.locator('[data-testid="jassim-bird-strip"], [data-testid="jassim-bird-sky"]').count()) === 0);
    await page.waitForTimeout(1_000);
    await page.reload();
    await page.getByTestId("input-ai-composer").waitFor({ timeout: 60_000 });
    await page.waitForTimeout(2_000);
    check("dismiss: cooldown after reload", (await page.locator('[data-testid="jassim-bird-strip"], [data-testid="jassim-bird-sky"]').count()) === 0);
    // The manual exception (this user dismissed the bird and never answered): «أريد حملة جاسم الطائر» lists the campaigns; playing does not reset the cooldown.
    const listed = await send(page, "أريد حملة جاسم الطائر");
    const list = listed.getByTestId("jassim-bird-manual-list");
    await list.waitFor({ timeout: 15_000 });
    check("manual: list shows the campaign", (await list.getByTestId("jassim-bird-campaign-1").innerText()).includes(F.productTitle));
    check("manual: listing starts nothing", (await list.getByTestId("jassim-bird-manual-play").count()) === 0);
    await shot(page, "bird-manual-list-mobile");
    await list.getByTestId("jassim-bird-play-1").click();
    const play = list.getByTestId("jassim-bird-manual-play");
    await play.waitFor({ timeout: 15_000 });
    const phone = page.viewportSize();
    await page.setViewportSize({ width: 390, height: 844 });
    const submitBox = await play.getByTestId("jassim-bird-submit").boundingBox();
    const cardBox = await play.boundingBox();
    check("manual: at 390 px the send button is whole inside its card", submitBox.x >= cardBox.x && submitBox.x + submitBox.width <= cardBox.x + cardBox.width, { submitBox, cardBox });
    if (phone) await page.setViewportSize(phone);
    check("manual: round labelled sponsored", ((await play.getByTestId("jassim-bird-sponsored").innerText()).trim()) === "مُموَّل");
    await play.getByTestId("jassim-bird-answer").fill(F.wrongAnswer);
    await play.getByTestId("jassim-bird-submit").click();
    const manualOutcome = list.getByTestId("jassim-bird-outcome");
    await manualOutcome.waitFor({ timeout: 15_000 });
    check("manual: wrong answer message", (await manualOutcome.innerText()).includes(F.wrongMessage));
    check("manual: no automatic bird appeared", (await page.locator('[data-testid="jassim-bird-strip"], [data-testid="jassim-bird-sky"]').count()) === 0);
    check("manual: the list comes back after the outcome", (await list.getByTestId("jassim-bird-play-1").count()) === 1);
    await context.close();
  }

  // 5. Reduced motion: shown, but no flight, flap or drift.
  {
    // This device's clock also runs five minutes ahead of the server: the bird still gets its own
    // 60 seconds, and the page does not ask for it again and again.
    const { context, page, counts } = await open(F.reduced, DESKTOP, { reducedMotion: "reduce", clockAheadMs: 5 * 60_000 });
    const strip = await checkStrip(page, "reduced motion");
    check("reduced motion: strip still", (await animationOf(strip)) === "none");
    check("reduced motion: wings still", (await animationOf(strip.locator(".jb-wing").first())) === "none");
    check("reduced motion: no drift", (await animationOf(strip.locator(".jb-flight"))) === "none");
    await page.reload();
    await strip.waitFor({ timeout: 30_000 });
    check("an opened round stays open after a reload", (await page.getByTestId("jassim-bird-sky").count()) === 0);
    const before = counts.current;
    await page.waitForTimeout(3_000);
    check("clock ahead: the bird stays and is not fetched again", (await page.getByTestId("jassim-bird-strip").count()) === 1 && counts.current - before <= 1, { before, after: counts.current });
    // A dismiss the server never records closes the bird with no error left in the page.
    expectedFailures.add("/dismiss");
    await page.route("**/api/jassim-bird/exposures/*/dismiss", (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "unavailable" }) }));
    const errorsBefore = report.pageErrors.length;
    await strip.getByTestId("jassim-bird-dismiss").click();
    await page.waitForTimeout(1_500);
    check("dismiss failure: no unhandled error in the page", report.pageErrors.length === errorsBefore, report.pageErrors.slice(errorsBefore));
    expectedFailures.delete("/dismiss");
    await context.close();
  }

  // 6. A win on desktop: the Reward Pass shows a QR and a short code.
  {
    const { context, page } = await open(F.winner, DESKTOP);
    const strip = await checkStrip(page, "desktop");
    await shot(page, "bird-strip-desktop");
    await strip.getByTestId("jassim-bird-answer").fill(F.answer);
    await strip.getByTestId("jassim-bird-submit").click();
    const outcome = strip.getByTestId("jassim-bird-outcome");
    await outcome.waitFor({ timeout: 15_000 });
    check("desktop: win", (await outcome.getAttribute("data-outcome")) === "WON", await outcome.innerText());
    await strip.getByTestId("jassim-bird-show-reward").click();
    const pass = page.getByTestId("jassim-bird-reward-pass");
    await pass.waitFor({ timeout: 15_000 });
    await pass.getByTestId("jassim-bird-qr").waitFor({ timeout: 15_000 });
    check("pass: QR image", (await pass.getByTestId("jassim-bird-qr").getAttribute("src"))?.startsWith("data:image/png"));
    const code = (await pass.getByTestId("jassim-bird-code").innerText()).trim();
    check("pass: short code", /^[0-9A-Z]{5}-[0-9A-Z]{5}$/.test(code), code);
    check("pass: ready to collect", (await pass.getByTestId("jassim-bird-pass-status").getAttribute("data-status")) === "ISSUED");
    report.code = code;
    await shot(page, "bird-reward-pass-desktop");
    // Save the pass on the device: a PNG picture of the pass, no network call.
    const [download] = await Promise.all([page.waitForEvent("download", { timeout: 15_000 }), pass.getByTestId("jassim-bird-save-pass").click()]);
    check("pass: saved as a picture", /\.png$/.test(download.suggestedFilename()), download.suggestedFilename());
    await pass.getByTestId("jassim-bird-saved").waitFor({ timeout: 15_000 });
    check("pass: saved status shown", true);
    // Closing the system share sheet saves nothing: no «saved» line, no file.
    await page.evaluate(() => {
      Object.defineProperty(navigator, "canShare", { configurable: true, value: () => true });
      Object.defineProperty(navigator, "share", { configurable: true, value: () => Promise.reject(new DOMException("closed", "AbortError")) });
    });
    let downloadedAfterCancel = false;
    page.once("download", () => { downloadedAfterCancel = true; });
    await pass.getByTestId("jassim-bird-save-pass").click();
    await page.waitForTimeout(1_500);
    check("pass: a closed share sheet says nothing was saved", (await pass.getByTestId("jassim-bird-saved").count()) === 0 && !downloadedAfterCancel, { downloadedAfterCancel });
    // A physical prize: the winner may share a phone with this advertiser only, by consent.
    const contact = pass.getByTestId("jassim-bird-contact");
    await contact.waitFor({ timeout: 15_000 });
    check("contact: offered, not shared", (await contact.getAttribute("data-shared")) === "false");
    await contact.getByTestId("jassim-bird-contact-phone").fill("0791234567");
    check("contact: share waits for consent", await contact.getByTestId("jassim-bird-contact-share").isDisabled());
    await contact.getByTestId("jassim-bird-contact-consent").check();
    await contact.getByTestId("jassim-bird-contact-share").click();
    await page.waitForFunction(() => document.querySelector('[data-testid="jassim-bird-contact"]')?.getAttribute("data-shared") === "true", undefined, { timeout: 15_000 });
    check("contact: shared after consent", true);
    await shot(page, "bird-contact-shared-desktop");
    await pass.getByTestId("jassim-bird-contact-withdraw").click();
    await page.waitForFunction(() => document.querySelector('[data-testid="jassim-bird-contact"]')?.getAttribute("data-shared") === "false", undefined, { timeout: 15_000 });
    check("contact: withdrawn", true);
    await context.close();
  }

  // 7. The merchant: verify the code, redeem once, a repeat is refused; then a new campaign card in chat.
  {
    const { context, page } = await open(F.seller, DESKTOP, { fakeCamera: true });
    const verifyMsg = await send(page, "تحقق من جائزة جاسم الطائر");
    const card = verifyMsg.getByTestId("jassim-bird-verify");
    await card.waitFor({ timeout: 15_000 });
    // Two quick taps while the camera is still opening: one camera, and stopping releases it.
    const scanButton = card.getByTestId("jassim-bird-scan");
    await scanButton.click();
    await scanButton.click();
    await page.waitForTimeout(1_200);
    const camera = () => page.evaluate(() => ({ opened: window.__cameraStreams.length, live: window.__cameraStreams.flatMap((stream) => stream.getTracks()).filter((track) => track.readyState === "live").length }));
    const whileScanning = await camera();
    await scanButton.click();
    await page.waitForTimeout(300);
    const afterStop = await camera();
    check("scan: a double tap opens the camera once and stopping releases it", whileScanning.opened === 1 && whileScanning.live === 1 && afterStop.live === 0, { whileScanning, afterStop });
    await card.getByTestId("jassim-bird-code-input").fill(report.code);
    await card.getByTestId("jassim-bird-verify-submit").click();
    const result = card.getByTestId("jassim-bird-verify-result");
    await result.waitFor({ timeout: 15_000 });
    check("merchant: code valid", (await result.getAttribute("data-status")) === "ISSUED", await result.innerText());
    await card.getByTestId("jassim-bird-redeem").click();
    await page.waitForFunction(() => document.querySelector('[data-testid="jassim-bird-verify-result"]')?.getAttribute("data-status") === "REDEEMED", undefined, { timeout: 15_000 });
    check("merchant: redeemed", true);
    await shot(page, "bird-merchant-redeemed-desktop");
    await card.getByTestId("jassim-bird-verify-submit").click();
    await page.waitForFunction((msg) => document.querySelector('[data-testid="jassim-bird-verify-result"]')?.textContent?.includes(msg), F.alreadyRedeemed, { timeout: 15_000 });
    check("merchant: a second check says already redeemed", (await result.innerText()).includes(F.alreadyRedeemed));
    check("merchant: no second redeem button", (await card.getByTestId("jassim-bird-redeem").count()) === 0);

    const asked = await send(page, "أنشئ حملة جاسم الطائر");
    const pick = asked.getByTestId("jassim-bird-pick-listing");
    await pick.waitFor({ timeout: 15_000 });
    check("merchant: asked which product", (await pick.innerText()).includes(F.secondTitle));
    const position = await pick.locator("li").evaluateAll((items, title) => items.findIndex((li) => li.textContent?.includes(title)) + 1, F.secondTitle);
    const draftMsg = await click(page, pick.locator("li").nth(position - 1).getByRole("button"));
    const merchant = draftMsg.getByTestId("jassim-bird-merchant-card");
    await merchant.waitFor({ timeout: 15_000 });
    check("merchant: draft card", (await merchant.getByTestId("jassim-bird-status").getAttribute("data-status")) === "DRAFT");
    check("merchant: price shown before approval", /\d+\.\d{3} د\.أ/.test(await merchant.getByTestId("jassim-bird-total").innerText()));
    check("merchant: missing fields listed", (await merchant.getByTestId("jassim-bird-missing").count()) === 1);
    check("merchant: approve not offered while incomplete", (await merchant.getByTestId("jassim-bird-approve").count()) === 0);
    check("merchant: no horizontal overflow", await noOverflow(page));
    await shot(page, "bird-merchant-draft-desktop");
    await context.close();
  }
  }
} catch (error) {
  report.failure = error instanceof Error ? error.message : String(error);
  try {
    report.lastAssistant = (await assistant(lastPage).last().innerText({ timeout: 2_000 })).slice(0, 600);
    await shot(lastPage, "failure");
  } catch { /* nothing more to keep */ }
} finally {
  await browser.close();
  await writeFile(env.JB_REPORT, JSON.stringify(report));
}
