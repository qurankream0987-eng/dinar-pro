/**
 * A shared product or store link opens that product or store: its own title, description and photo without
 * JavaScript, a real 404 for what is not public, and the page itself in the browser.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const here = path.dirname(fileURLToPath(import.meta.url.replace("/.test-build/", "/test/")));
process.env.DINAR_WEB_DIST = path.resolve(here, "../../dinar/dist/public");
process.env.APP_ORIGIN = "https://shop.example.test";
process.env.PUBLIC_CANONICAL_HOST = "localhost"; // the public host here; 127.0.0.1 stands for any other
const { seedSearchFixture, idOf, SELLERS } = await import("./search-fixture");
const { default: app } = await import("../src/app");
const { db, pool, businessOperatingProfiles, businessProfiles, markets, offers } = await import("@workspace/db");
const { sharedShell } = await import("../src/lib/web-frontend");
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
await seedSearchFixture();
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => { server.close(); await pool.end(); });

const page = async (pathname: string, cookie = "") => {
  const response = await fetch(`${origin}${pathname}`, { headers: { cookie } });
  return { status: response.status, html: await response.text(), cookie: response.headers.get("set-cookie") ?? "" };
};
const meta = (html: string, key: string) => new RegExp(`<meta (?:name|property)="${key}" content="([^"]*)"`, "u").exec(html)?.[1];
const phone = idOf("هاتف سامسونج جالكسي A55");

const business = async (id: string, name: string) => {
  const [photo] = await db.select({ data: offers.data }).from(offers).where(eq(offers.id, phone));
  await db.insert(businessProfiles).values({
    id, ownerUserId: SELLERS.b, marketId: "JO", displayName: name, normalizedName: `n-${id}`, categoryKey: "OTHER", description: "إلكترونيات مجربة", legalName: "Synthetic", legalForm: "COMPANY",
    verificationStatus: "VERIFIED", verifiedAt: new Date(), verifiedBy: SELLERS.a, publicationStatus: "PUBLISHED", idempotencyKey: randomUUID(),
    photos: [(photo!.data as { imageUrl: string }).imageUrl], contact: { phone: "+962790000001", phoneVisibility: "PUBLIC", phonePublicConsentAt: new Date().toISOString() },
  });
};

test("PUB-1 a product link carries the product's own title, description and photo, and stays out of search engines", async () => {
  const shown = await page(`/listings/${phone}`);
  assert.equal(shown.status, 200);
  assert.match(shown.html, /<title>هاتف سامسونج جالكسي A55 — JassimAI<\/title>/u);
  assert.equal(shown.html.match(/<title>/gu)!.length, 1);
  assert.equal(shown.html.match(/property="og:title"/gu)!.length, 1, "the site's own tags are replaced, not doubled");
  assert.match(meta(shown.html, "og:description")!, /JOD · عمان · /u);
  assert.match(meta(shown.html, "og:image")!, /^https:\/\/shop\.example\.test\/api\/storage\/objects\/listing-photos\//u);
  assert.equal(meta(shown.html, "og:url"), `https://shop.example.test/listings/${phone}`);
  assert.equal(meta(shown.html, "robots"), "noindex");
  assert.match(shown.html, /<h1>هاتف سامسونج جالكسي A55<\/h1>/u);
  const image = await fetch(`${origin}${new URL(meta(shown.html, "og:image")!).pathname}`);
  assert.equal(image.status, 200, "a chat app can read the photo without an account");
  assert.doesNotMatch(shown.html, /\+962|079\d{7}/u, "no contact number in the page");
  assert.match((await page("/")).html, /<title>JassimAI — جاسم، مساعدك الذكي<\/title>/u, "the home page keeps its own");
});

test("PUB-2 what is not public is a 404, and says nothing about the item", async () => {
  for (const title of ["سيارة كيا ريو موقوفة", "سيارة من بائع موقوف", "سيارة مخفية بالإشراف", "سيارة مسودة", "هاتف ممنوع البيع"]) {
    const hidden = await page(`/listings/${idOf(title)}`);
    assert.equal(hidden.status, 404, title);
    assert.ok(!hidden.html.includes(title), title);
    assert.equal((await fetch(`${origin}/api/listings/${idOf(title)}`, { headers: { cookie: "bdinar_guest_market=JO" } })).status, 404, `${title}: the API agrees`);
  }
  assert.equal((await page("/listings/none")).status, 404);
  assert.equal((await page(`/business/${randomUUID()}`)).status, 404);
  assert.equal((await page("/policies")).status, 200);
});

test("PUB-3 seller text cannot leave its place in the page", () => {
  const html = sharedShell('<head><title>x</title></head><div id="root"></div>', { title: `"><script>1</script> $& $'`, description: "</p><img>", marketId: "JO", path: "/listings/a" }, "/listings/a");
  assert.doesNotMatch(html, /<script>|<img>/u);
  assert.ok(html.includes("&quot;&gt;&lt;script&gt;1&lt;/script&gt; $&amp; $&#39;"));
});

test("PUB-4 a store opens by either of its ids, also when it never set up a conversation profile", async () => {
  const [bare, full, operating] = [randomUUID(), randomUUID(), randomUUID()];
  await business(bare, "متجر بلا ملف محادثة");
  await business(full, "متجر بملف محادثة");
  await db.insert(businessOperatingProfiles).values({ id: operating, d2BusinessId: full, ownerUserId: SELLERS.b, marketId: "JO", operatingMode: "INTERNAL_DINAR", businessType: "SHOP", displayName: "متجر بملف محادثة", status: "ACTIVE" } as typeof businessOperatingProfiles.$inferInsert);
  const product = idOf("جوال آيفون 13 مستعمل");
  await db.update(offers).set({ businessProfileId: bare }).where(eq(offers.id, product));
  const store = async (id: string) => (await fetch(`${origin}/api/businesses/${id}/storefront`, { headers: { cookie: "bdinar_guest_market=JO" } }));
  const data = await (await store(bare)).json() as any;
  assert.equal(data.name, "متجر بلا ملف محادثة", JSON.stringify(data));
  assert.deepEqual(data.listings.map((item: any) => item.id), [product]);
  for (const id of [full, operating]) assert.equal((await store(id)).status, 200, id);
  const shown = await page(`/business/${bare}`);
  assert.equal(shown.status, 200);
  assert.equal(meta(shown.html, "og:title"), "متجر بلا ملف محادثة — JassimAI");
  assert.match(meta(shown.html, "og:description")!, /إلكترونيات مجربة · جوال آيفون 13/u);
  assert.ok(meta(shown.html, "og:image"));
  await db.update(businessOperatingProfiles).set({ status: "SUSPENDED" }).where(eq(businessOperatingProfiles.id, operating));
  for (const id of [full, operating]) {
    assert.equal((await store(id)).status, 404, "a suspended store has no page by its other id either");
    assert.equal((await page(`/business/${id}`)).status, 404);
  }
});

test("PUB-5 a first visit opens in the item's market; a market already chosen is kept", async () => {
  const { guestDefaultMarket } = await import("../src/lib/markets");
  const first = await page(`/listings/${phone}`);
  assert.equal(/bdinar_guest_market=JO/u.test(first.cookie), guestDefaultMarket() !== "JO");
  assert.equal((await page(`/listings/${phone}`, "bdinar_guest_market=KW")).cookie, "");
});

test("PUB-6 the browser stays on the product, and its buttons work for a visitor", async () => {
  const { chromium } = await import(pathToFileURL(path.resolve(here, "../../dinar/node_modules/@playwright/test/index.mjs")).href);
  const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH ?? process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE });
  try {
    for (const [name, width, height] of [["phone", 390, 844], ["desktop", 1440, 900]] as const) {
      const context = await browser.newContext({ viewport: { width, height }, locale: "ar" });
      await context.addCookies([{ name: "bdinar_guest_market", value: "JO", url: origin }]);
      const tab = await context.newPage();
      const errors: string[] = [];
      tab.on("pageerror", (error) => errors.push(error.message));
      await tab.goto(`${origin}/listings/${phone}`, { waitUntil: "domcontentloaded" });
      await tab.getByTestId("status-listing-inventory").waitFor({ timeout: 30_000 });
      assert.equal(new URL(tab.url()).pathname, `/listings/${phone}`);
      assert.equal(await tab.title(), "هاتف سامسونج جالكسي A55 — JassimAI");
      assert.equal(await tab.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, `${name}: no side scroll`);
      if (process.env.DINAR_BROWSER_EVIDENCE_DIR) await tab.waitForTimeout(3_000), await tab.screenshot({ path: `${process.env.DINAR_BROWSER_EVIDENCE_DIR}/product-${name}.png` });
      await tab.getByTestId("link-brand").first().click({ timeout: 5_000 }).catch(() => tab.goto(`${origin}/`));
      await tab.getByTestId("input-ai-composer").waitFor({ timeout: 30_000 });
      assert.equal(await tab.title(), "JassimAI — جاسم، مساعدك الذكي");
      assert.deepEqual(errors, []);
      if (name === "desktop") {
        await tab.goto(`${origin}/listings/${phone}`);
        await tab.getByRole("link", { name: "إلكترونيات" }).click();
        await tab.waitForURL(/\/ai/u);
        await tab.waitForFunction(() => (document.querySelector('[data-testid="input-ai-composer"]') as HTMLTextAreaElement | null)?.value.includes("إلكترونيات"), undefined, { timeout: 30_000 });
      }
      await tab.goto(`${origin}/listings/none`);
      await tab.getByText("هذا العرض غير متاح").waitFor({ timeout: 30_000 });
      await context.close();
    }
  } finally { await browser.close(); }
});

test("PUB-7 search engines: nothing changes until the switch is on, and then only on the public host", async () => {
  const canonicalOrigin = origin.replace("127.0.0.1", "localhost");
  const read = async (base: string, pathname: string) => { const r = await fetch(`${base}${pathname}`); return { status: r.status, text: await r.text(), header: r.headers.get("x-robots-tag") }; };
  const closed = async (base: string, why: string) => {
    const shown = await read(base, `/listings/${phone}`);
    assert.equal(meta(shown.text, "robots"), "noindex", why);
    assert.doesNotMatch(shown.text, /rel="canonical"|application\/ld\+json/u, why);
    assert.doesNotMatch((await read(base, "/robots.txt")).text, /Allow: \/(?:listings|business)/u, why);
    assert.doesNotMatch((await read(base, "/sitemap.xml")).text, /\/listings\//u, why);
  };
  await closed(canonicalOrigin, "switch off");
  process.env.DINAR_PRODUCT_INDEXING = "true";
  try {
    await closed(origin, "another host");
    process.env.DINAR_DEPLOYMENT_ENV = "staging";
    await closed(canonicalOrigin, "staging, whatever the switch says");
    assert.match((await read(canonicalOrigin, `/listings/${phone}`)).header!, /noindex/u);
    delete process.env.DINAR_DEPLOYMENT_ENV;

    const url = `https://localhost/listings/${phone}`;
    const [row] = await db.select().from(offers).where(eq(offers.id, phone));
    await db.update(offers).set({ data: { ...row!.data, description: "نظيف </script><script>alert(1)</script>", attributes: { ...(row!.data.attributes ?? {}), brand: "Samsung", condition: "مستعمل" } } }).where(eq(offers.id, phone));
    const shown = (await read(canonicalOrigin, `/listings/${phone}?utm_source=x`)).text;
    assert.match(meta(shown, "robots")!, /^index/u);
    assert.ok(shown.includes(`<link rel="canonical" href="${url}" />`), "one address, whatever follows it");
    const blocks = [...shown.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gsu)];
    assert.equal(blocks.length, 1);
    assert.doesNotMatch(shown, /<script>alert/u);
    const data = JSON.parse(blocks[0]![1]!);
    assert.equal(data["@type"], "Product");
    assert.equal(data.name, "هاتف سامسونج جالكسي A55");
    assert.equal(data.brand.name, "Samsung");
    assert.ok(data.image[0].startsWith("https://localhost/api/storage/objects/"));
    assert.equal(data.offers.priceCurrency, "JOD");
    assert.equal(Number(data.offers.price), row!.unitPriceMinor! / 1000);
    assert.equal(data.offers.availability, "https://schema.org/InStock");
    assert.equal(data.offers.itemCondition, "https://schema.org/UsedCondition");
    assert.doesNotMatch(shown, /aggregateRating|\+962|079\d{7}/u, "no invented rating, no contact number");

    const missing = await read(canonicalOrigin, "/listings/none");
    assert.equal(missing.status, 404);
    assert.equal(meta(missing.text, "robots"), "noindex");

    const map = (await read(canonicalOrigin, "/sitemap.xml")).text;
    assert.ok(map.includes(`<loc>${url}</loc>`));
    assert.match(map, /<loc>https:\/\/localhost\/business\//u);
    for (const title of ["سيارة كيا ريو موقوفة", "سيارة من بائع موقوف", "سيارة مخفية بالإشراف", "سيارة مسودة", "هاتف ممنوع البيع"]) assert.ok(!map.includes(idOf(title)), title);
    // Every address in the map opens; none is a page a visitor cannot see.
    const paths = [...map.matchAll(/<loc>https:\/\/localhost(\/(?:listings|business)\/[^<]+)<\/loc>/gu)].map((match) => match[1]!);
    for (const pathname of paths) assert.equal((await read(canonicalOrigin, pathname)).status, 200, pathname);

    // What robots.txt leaves readable is enough to draw the page.
    const allowed = [...(await read(canonicalOrigin, "/robots.txt")).text.matchAll(/^Allow: (.+)$/gmu)].map((match) => match[1]!);
    const { chromium } = await import(pathToFileURL(path.resolve(here, "../../dinar/node_modules/@playwright/test/index.mjs")).href);
    const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH ?? process.env.REPLIT_PLAYWRIGHT_CHROMIUM_EXECUTABLE });
    try {
      const context = await browser.newContext({ locale: "ar" });
      const tab = await context.newPage();
      await tab.route("**/*", (route: any) => {
        const { pathname } = new URL(route.request().url());
        return allowed.some((rule) => (rule.endsWith("$") ? pathname === rule.slice(0, -1) : pathname.startsWith(rule))) ? route.continue() : route.abort();
      });
      await tab.goto(`${canonicalOrigin}/listings/${phone}`, { waitUntil: "domcontentloaded" });
      await tab.getByTestId("status-listing-inventory").waitFor({ timeout: 30_000 });
      assert.equal(await tab.title(), "هاتف سامسونج جالكسي A55 — JassimAI");
    } finally { await browser.close(); }
  } finally {
    delete process.env.DINAR_PRODUCT_INDEXING;
    delete process.env.DINAR_DEPLOYMENT_ENV;
  }
});
