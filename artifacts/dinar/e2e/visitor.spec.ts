/** What someone without an account can do, and where they are asked to open one. */
import { expect, test } from "./jassim";
import { PRODUCTION } from "./site";

test("زائر مستعجل: يرسل قبل اكتمال الصفحة", async ({ jassim }) => {
  await jassim.open({ hurried: true });
  await expect((await jassim.say("مرحبا")).getByTestId("rich-text").first()).not.toBeEmpty();
});

test.describe(() => {
  test.beforeEach(async ({ jassim }) => jassim.open());

  test("زائر: الصفحة الأولى والتحية", async ({ jassim }) => {
    await jassim.fits();
    const answer = await jassim.say("مرحبا");
    await expect(answer.getByTestId("rich-text").first()).not.toBeEmpty();
    await expect(answer.getByTestId("ai-results-list")).toHaveCount(0);
    await jassim.fits();
  });

  test("زائر: يبحث عن منتج ويفتح صفحته ثم يطلب الشراء", async ({ jassim, page }) => {
    // What is for sale on production changes: the newest product's own name is asked for.
    const listed = PRODUCTION ? ((await (await page.request.get("/api/listings")).json()) as { title: string }[]) : [];
    test.skip(PRODUCTION && !listed.length, "nothing is for sale on this site yet");
    const results = await jassim.say(PRODUCTION ? `ابحث عن ${listed[0]!.title}` : "ابي كرسي مكتب");
    const product = results.locator('[data-testid^="card-listing"]').first();
    await expect(product).toBeVisible();
    await expect(product).toContainText(/\d/);
    await jassim.fits();
    const href = await results.locator('a[href^="/listings/"]').first().getAttribute("href");

    const buying = await jassim.say("بدي أشتري الأول");
    await expect(buying.getByTestId("guest-sign-in-card")).toBeVisible();
    await jassim.fits();

    await page.goto(href!, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible({ timeout: 30_000 });
    await jassim.fits();
  });

  test("زائر: يسأل عن ربط متجره وعن جاسم الطائر", async ({ jassim }) => {
    await expect((await jassim.say("اربط متجري")).getByTestId("guest-sign-in-card")).toBeVisible();
    await expect((await jassim.say("جاسم الطائر")).getByTestId("guest-sign-in-card")).toBeVisible();
  });

  test("زائر: يريد إعلانًا لمنتجه", async ({ jassim }) => {
    await jassim.say("ابي كرسي مكتب");
    const answer = await jassim.say("أريد أعمل إعلان لمنتجي");
    await expect(answer.getByTestId("ai-results-empty")).toHaveCount(0, { timeout: 1_000 });
  });

  test("زائر: السياسات تفتح", async ({ jassim, page }) => {
    for (const path of ["/terms", "/privacy", "/policies"]) {
      await page.goto(path, { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading").first()).toBeVisible();
      await jassim.fits();
    }
  });
});
