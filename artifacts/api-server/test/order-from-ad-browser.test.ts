/**
 * The two places a page has to say which ad was opened, so that an order can be traced to it: a visitor who
 * opens an ad and then signs in, and a paid search result opened inside the conversation. Real Chromium, the
 * built web app, the real API, a disposable loopback database. No payment, no provider.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
import { and, eq } from "drizzle-orm";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const here = path.dirname(fileURLToPath(import.meta.url.replace("/.test-build/", "/test/")));
process.env.DINAR_WEB_DIST = path.resolve(here, "../../dinar/dist/public");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
const { seedSearchFixture, idOf } = await import("./search-fixture");
const { default: app } = await import("../src/app");
const { db, pool, adClickEvents, listingPromotions, markets, offers, promotionAttributions, promotionProducts } = await import("@workspace/db");
const { actorKey } = await import("../src/lib/commercial-policy");
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
await seedSearchFixture();
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => { server.close(); await pool.end(); });

const campaign = async (listingId: string, placement: string, productId: string) => {
  const [offer] = await db.select({ sellerId: offers.sellerId }).from(offers).where(eq(offers.id, listingId));
  const id = randomUUID();
  await db.insert(listingPromotions).values({
    id, listingId, sellerId: offer!.sellerId, marketId: "JO", productId, productNameSnapshot: "fixture", categoryIdSnapshot: "electronics", priceMinorSnapshot: 6_000, currencyCodeSnapshot: "JOD", placementSnapshot: placement,
    durationDaysSnapshot: 7, status: "ACTIVE", paymentStatus: "SIMULATION_CAPTURED", startsAt: new Date(Date.now() - 86_400_000), expiresAt: new Date(Date.now() + 6 * 86_400_000),
  } as any);
  return id;
};
const opened = async (promotionId: string, userId: string) => (await db.select().from(promotionAttributions).where(and(eq(promotionAttributions.promotionId, promotionId), eq(promotionAttributions.viewerKey, actorKey(userId)), eq(promotionAttributions.engagementKind, "DETAIL_OPENED")))).length;
const eventually = async (check: () => Promise<boolean>, what: string) => {
  for (let n = 0; n < 60; n++) { if (await check()) return; await new Promise((resolve) => setTimeout(resolve, 250)); }
  assert.fail(what);
};

test("OFA-1 a visitor's opened ad and an opened paid result reach the server under the buyer's key", async () => {
  await db.insert(promotionProducts).values({ id: "ofa-hero", marketId: "JO", categoryId: null, name: "OFA", priceMinor: 6_000, currencyCode: "JOD", durationDays: 7, placement: "HERO", productType: "HERO_BANNER", subjectKinds: ["LISTING"] } as any);
  const banner = await campaign(idOf("هاتف سامسونج جالكسي A55"), "HERO", "ofa-hero");
  const paidPhone = idOf("هاتف مستعمل رقم 3");
  const paid = await campaign(paidPhone, "SEARCH_AND_CHAT", "sf-product");
  const { chromium } = await import(pathToFileURL(path.resolve(here, "../../dinar/node_modules/@playwright/test/index.mjs")).href);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH ?? process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: "ar" });
    await context.addCookies([{ name: "bdinar_guest_market", value: "JO", url: origin }]);
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error: Error) => errors.push(error.message));
    await page.goto(origin);
    await page.getByTestId("hero-sponsored-card").click({ timeout: 30_000 });
    await eventually(async () => (await db.select().from(adClickEvents).where(eq(adClickEvents.promotionId, banner))).length === 1, "the visitor's click is recorded");
    assert.deepEqual(await context.cookies().then((all: { name: string }[]) => all.map((cookie) => cookie.name).filter((name) => /ad|promo|click/iu.test(name))), [], "no ad cookie");

    // The account opens in this same page; the page notices it as it notices a sign-in in another tab.
    const userId = await page.evaluate(async () => {
      const post = async (url: string, body: unknown) => (await fetch(`/api${url}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json();
      const phone = { phoneCountryCode: "+965", phoneNumber: String(51_260_000 + (Date.now() % 5_000)) };
      const sent = await post("/auth/phone-verification/challenges", phone);
      const verified = await post("/auth/phone-verification/challenges/verify", { challengeId: sent.challengeId, code: sent.developmentCode });
      const password = `Ofa-${crypto.randomUUID().slice(0, 12)}!`;
      const made = await post("/auth/register", { displayName: "مشتر", accountCountry: "KW", ...phone, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.verificationToken });
      document.dispatchEvent(new Event("visibilitychange"));
      return made.user?.id as string;
    });
    assert.ok(userId, "the account opened");
    await eventually(async () => (await opened(banner, userId)) === 1, "the visitor's ad is tied to the new account");
    assert.equal((await db.select().from(adClickEvents).where(eq(adClickEvents.promotionId, banner))).length, 1, "it is not a second click");

    await page.goto(origin);
    const composer = page.getByTestId("input-ai-composer");
    await composer.fill("أبحث عن هاتف");
    await composer.press("Enter");
    const open = page.getByTestId(`button-open-result-${paidPhone}`);
    await open.waitFor({ state: "attached", timeout: 60_000 });
    // A click within two seconds of the ad's arrival is judged automatic, so a person's pace is kept.
    await page.waitForTimeout(2_500);
    assert.equal(await opened(paid, userId), 0);
    await open.click();
    await eventually(async () => (await opened(paid, userId)) === 1, "opening a paid result is its click");
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
});
