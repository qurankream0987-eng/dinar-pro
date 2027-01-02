/**
 * The same with a test account: buy, sell, advertise, connect. Every journey stops before money: an order is
 * never sent and a payment page is at most opened. On acceptance a product is really published, then removed.
 */
import { expect, test } from "./jassim";
import { ACCOUNT, PRODUCTION } from "./site";

test.skip(!ACCOUNT, "no test account");

test.beforeEach(async ({ jassim, context, baseURL }) => {
  // Not typed on the page, so a failure's picture can never show it.
  const signedIn = await context.request.post("/api/auth/login", { data: loginOf(ACCOUNT!), headers: { origin: baseURL! } }).then((response) => response.status(), () => 0);
  expect(signedIn, "the test account's sign-in").toBe(200);
  await jassim.open();
  await jassim.newConversation();
});

/** «+962791234567» as the sign-in form sends it: the market's country codes first. */
function loginOf({ phone, password }: { phone: string; password: string }) {
  const [, phoneCountryCode, phoneNumber] = /^(\+(?:962|965|966|971|973|974|968|964|20|1|44|\d{2,3}?))(\d{6,12})$/.exec(phone.replace(/[\s-]/g, "")) ?? [];
  return { phoneCountryCode, phoneNumber, password };
}

/** A photo drawn in the browser; the repository holds no picture. */
async function photo(page: import("@playwright/test").Page) {
  const data = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement("canvas"), { width: 900, height: 700 });
    const draw = canvas.getContext("2d")!;
    const box = (color: string, x: number, y: number, w: number, h: number) => { draw.fillStyle = color; draw.fillRect(x, y, w, h); };
    box("#e9e1d6", 0, 0, 900, 700);
    box("#8a5a2b", 180, 240, 540, 60);
    box("#8a5a2b", 200, 300, 40, 260);
    box("#8a5a2b", 660, 300, 40, 260);
    return canvas.toDataURL("image/jpeg", 0.9).split(",")[1]!;
  });
  return { name: "table.jpg", mimeType: "image/jpeg", buffer: Buffer.from(data, "base64") };
}

test("حساب: يشتري منتجًا حتى زر الإرسال", async ({ jassim, page }) => {
  // Production holds only what its sellers listed: the journey asks for one of those, as the visitor's search does.
  const listed = PRODUCTION ? ((await (await page.request.get("/api/listings")).json()) as { title: string }[]) : [];
  test.skip(PRODUCTION && !listed.length, "nothing is for sale on this site yet");
  await jassim.say(PRODUCTION ? `ابحث عن ${listed[0]!.title}` : "ابي كرسي مكتب");
  const answer = await jassim.say("بدي أشتري الأول");
  // An account with an order already open for it sees that order, and can ask for another.
  const another = answer.getByTestId("direct-order-another");
  await expect(answer.getByTestId("direct-order-form").or(another).first()).toBeVisible();
  if (await another.isVisible()) await another.click();
  const form = answer.getByTestId("direct-order-form");
  await expect(form.getByTestId("direct-order-total")).toContainText(/\d/);
  await expect(form).toContainText(/الاستلام|التوصيل/u);
  await expect(form.getByTestId("direct-order-submit")).toBeEnabled();
  await jassim.fits();
});

/** The test account may have no plan: the plans card is then the right answer, and nothing is bought. */
const FOR_SUBSCRIBERS = /جاسم (?:جو|برو)/u;
const ADS: [string, string, RegExp][] = [
  ["إعلان مميز", "أريد إعلان مميز لمنتجي", /إعلان مميز/u],
  ["جاسم روح بِع لي", "روح بيع لي", /جاسم روح/u],
  ["ترويج سريع", "روّج منتجي", /الباقة|خيارات الترويج/u],
];

test(PRODUCTION ? "حساب: يجهّز منتجًا من صورة ويرى كل أنواع الحملات" : "حساب: ينشر منتجًا من صورة ويروّجه حتى الدفع ثم يحذفه", async ({ jassim, page, browser, baseURL }) => {
  test.setTimeout(300_000);
  const mine = async () => ((await (await page.request.get("/api/listings?own=true")).json()) as { id: string; title: string; status: string }[]).filter((row) => row.title.includes("تجربة آلية") && row.status === "PUBLISHED").map((row) => row.id);
  const removeTestProducts = async () => {
    for (const id of await mine()) await page.request.delete(`/api/listings/${id}`, { headers: { origin: baseURL! }, data: {} });
    expect((await mine()).length, "test products left published").toBe(0);
  };
  await removeTestProducts();
  try {
    await test.step("بطاقة المنتج", async () => {
      await page.locator('form[aria-label="إرسال رسالة"] input[type="file"]').first().setInputFiles(await photo(page));
      const draft = (await jassim.say("أريد أبيع طاولة خشب تجربة آلية مستعملة بسعر 25 دينار في عمان خلدا، الاستلام من عندي")).getByTestId("draft-review");
      await expect(draft.getByTestId("draft-field-title")).toContainText("طاولة");
      await expect(draft.getByTestId("draft-field-unitPrice")).toContainText("25");
      await expect(draft.getByTestId("draft-review-photos")).toBeVisible();
      await jassim.fits();
      if (PRODUCTION) return draft.getByTestId("draft-cancel").click();
      await jassim.answerTo(() => draft.getByTestId("draft-publish").click());
      const published = await jassim.answerTo(() => page.getByTestId("draft-publish-confirm").last().click());
      // Every run publishes: an account on the free plan reaches its month's listings. Refused as designed, so the rest is not run.
      test.skip((await mine()).length === 0 && /وصلت حد إعلاناتك/u.test(`${await published.innerText()} ${await page.locator("body").innerText()}`), "the test account used this month's listings");
    });
    if (!PRODUCTION)
      await test.step("يراه الزائر", async () => {
        await expect.poll(async () => (await mine()).length, { timeout: 60_000 }).toBe(1);
        const visitor = await (await browser.newContext({ baseURL })).newPage();
        await visitor.goto(`/listings/${(await mine())[0]}`, { waitUntil: "domcontentloaded" });
        await expect(visitor.getByRole("heading", { level: 1 }).first()).toContainText("طاولة", { timeout: 30_000 });
        await visitor.context().close();
      });
    // On production the account needs a published product of its own to advertise.
    test.skip(PRODUCTION && !((await (await page.request.get("/api/listings?own=true")).json()) as { status: string }[]).some((row) => row.status === "PUBLISHED"), "the production test account has no product to advertise");
    await jassim.newConversation();
    for (const [name, ask, expected] of ADS)
      await test.step(name, async () => {
        const reply = await jassim.say(ask);
        const card = reply.getByTestId("commercial-surface").first();
        await expect(reply).toContainText(new RegExp(`${expected.source}|${FOR_SUBSCRIBERS.source}`, "u"));
        if (FOR_SUBSCRIBERS.test(await reply.innerText())) return jassim.fits();
        await expect(card).toContainText(expected);
        await expect(card).toContainText(/\d\.\d{3} JOD/u);
        await jassim.fits();
      });
    await test.step("جاسم الطائر", async () => {
      const reply = await jassim.say("أطلق حملة جاسم الطائر لمنتجي");
      await expect(reply.locator('[data-testid^="jassim-bird"]').or(reply.getByText(FOR_SUBSCRIBERS)).first()).toBeVisible();
      await jassim.fits();
    });
    if (PRODUCTION) return;
    await test.step("صفحة الدفع", async () => {
      await (await jassim.say("روّج منتجي")).getByTestId("commercial-confirm").click();
      await expect(page.locator('[data-testid="promotion-checkout"], [data-testid^="embedded-"], [data-testid="payment-card"]').last()).toBeVisible({ timeout: 40_000 });
    });
  } finally {
    await removeTestProducts();
  }
});

test("حساب: يربط متجره بجاسم كونكت", async ({ jassim }) => {
  const intro = await jassim.say("اربط متجري");
  await expect(intro.getByTestId("connect-intro-link").or(intro.getByTestId("store-link")).first()).toBeVisible();
  const status = await jassim.say("حالة ربط متجري");
  await expect(status).toContainText(/ربط|متجر/u);
  await jassim.fits();
});

test("حساب: قائمة أسعار الجملة حتى المراجعة", async ({ jassim, page }) => {
  const me = (await (await page.request.get("/api/auth/me")).json()) as { sheetImport?: boolean };
  test.skip(!me.sheetImport, "price lists are off on this site");
  const list = "باركود,اسم الصنف,السعر (د.أ)\n2000000000015,أرز تجربة آلية 5 كيلو,4.000\n2000000000022,سكر تجربة آلية 2 كيلو,1.500\n";
  await page.locator('form[aria-label="إرسال رسالة"] input[type="file"]').first().setInputFiles({ name: "prices.csv", mimeType: "text/csv", buffer: Buffer.from(list) });
  await page.getByTestId("button-send-ai-message").click();
  const card = page.getByTestId("catalog-import-card").last();
  await expect(card.locator('[data-testid="catalog-import-item"]')).toHaveCount(2, { timeout: 60_000 });
  await jassim.fits();
  await card.getByTestId("catalog-import-discard").click();
  await card.getByTestId("catalog-import-discard-confirm").click();
  await expect(card.getByTestId("catalog-import-discard-confirm")).toHaveCount(0);
  await expect(card.getByTestId("catalog-import-discard")).toHaveCount(0);
});
