/** Browser driver of BP-01c in api-server/test/jassim-bird-provider-payment.test.ts: the seller's own card, before and after payment. */
import { chromium } from "@playwright/test";

const { BP_WEB: WEB, BP_API: API, BP_COOKIE: COOKIE, BP_USER: USER, BP_CONVERSATION: CONVERSATION, BP_BIRD: BIRD, CHROMIUM_PATH, REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE } = process.env;
const browser = await chromium.launch({ headless: true, executablePath: CHROMIUM_PATH ?? REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE });
try {
  const context = await browser.newContext({ baseURL: WEB, viewport: { width: 390, height: 844 }, locale: "ar" });
  await context.addInitScript(({ id, user }) => localStorage.setItem(`dinar-conversation:${user}:JO`, id), { id: CONVERSATION, user: USER });
  const split = COOKIE.indexOf("=");
  await context.addCookies([{ name: COOKIE.slice(0, split), value: COOKIE.slice(split + 1), domain: new URL(WEB).hostname, path: "/", httpOnly: true, sameSite: "Lax" }]);
  await context.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    const headers = await route.request().allHeaders();
    for (const header of ["host", "content-length", "sec-fetch-site"]) delete headers[header];
    try { await route.fulfill({ response: await route.fetch({ url: `${API}${url.pathname}${url.search}`, headers: { ...headers, origin: API, referer: `${API}/` } }) }); } catch { /* context closed */ }
  });
  const page = await context.newPage();
  // The card reads its campaign again by itself: what matters is what it shows after that answer.
  const read = page.waitForResponse((response) => response.url().includes(`/merchant/campaigns/${BIRD}`) && response.ok(), { timeout: 60_000 });
  await page.goto("/");
  const card = page.getByTestId("jassim-bird-merchant-card").last();
  await card.waitFor({ timeout: 60_000 });
  await read;
  await page.waitForTimeout(1_500);
  const link = card.getByTestId("bird-checkout-link");
  console.log(`REPORT ${JSON.stringify({ link: (await link.count()) ? await link.getAttribute("href") : null, approve: await card.getByTestId("jassim-bird-approve").count(), status: await card.getByTestId("jassim-bird-status").getAttribute("data-status") })}`);
} finally {
  await browser.close();
}
