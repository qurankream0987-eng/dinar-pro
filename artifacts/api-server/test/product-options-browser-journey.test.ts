/**
 * 1B in a real browser (Chromium, 390 and 1440): a seller's stored options reach the buyer's smart
 * card; the buyer chooses on the card (stage layers and option controls come only from those
 * options), every tap is priced by the server, the sold-out value cannot be chosen, the card adds
 * the exact choice to the cart, and the cart page shows that choice. No order is created.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, unlink } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { db, markets, pool } from "@workspace/db";
import { SmartStoreCard } from "@workspace/api-zod/smart-store-card";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
// Contact-first release: this suite exercises the dormant cart/checkout module (owner decision 05/12).
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
process.env.VITE_BDINAR_COMMERCE_MODE = "CHECKOUT"; // the web build offers the dormant cart too

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.62.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 51_500_000 + ((Date.now() + process.pid) % 150_000);
let offset = 0;
async function register(name: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Opt-${randomUUID().slice(0, 10)}!`;
  const registered = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id as string, cookie: registered.cookie };
}

await test("1B options in a real browser at 390 and 1440: card choices, server totals, cart line with its options", async () => {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const [seller, buyer] = await Promise.all(["مطعم المتصفح", "مشتري المتصفح"].map(register));
  const created = await request("/listings", "POST", {
    title: `برغر كلاسيك ${randomUUID().slice(0, 4)}`, description: "برغر للاختبار فقط", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: "2.500", inventoryMode: "LIMITED", availableQuantity: 10, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
  }, seller.cookie);
  assert.equal(created.status, 201, created.raw);
  const listingId = created.data.id as string;
  const set = await request(`/listings/${listingId}/options`, "PUT", {
    groups: [
      { kind: "SIZE", label: "الحجم", selection: "SINGLE", required: true, values: [{ label: "صغير", deltaMinor: 0 }, { label: "كبير", deltaMinor: 1250 }, { label: "عائلي", deltaMinor: 3000, available: false }] },
      { kind: "ADDON", label: "إضافات", selection: "MULTI", required: false, max: 2, values: [{ label: "جبنة شيدر", deltaMinor: 350 }, { label: "خس", deltaMinor: 0 }, { label: "صوص خاص", deltaMinor: 150 }, { label: "بصل مكرمل", deltaMinor: 200, available: false }] },
    ],
  }, seller.cookie);
  assert.equal(set.status, 200, set.raw);
  const issued = await request("/smart-store/cards", "POST", { listingIds: [listingId] }, buyer.cookie);
  assert.equal(issued.status, 201, issued.raw);
  const card = SmartStoreCard.parse(issued.data);
  const id = (group: string, label: string) => set.data.options.groups.find((g: any) => g.label === group).values.find((v: any) => v.label === label).id as string;
  const web = await startDinarBrowserTestWeb(base.replace(/\/api$/, ""));
  const resultPath = `/tmp/dinar-options-browser-${randomUUID()}.json`;
  try {
    await promisify(execFile)(process.execPath, [process.cwd() + "/../dinar/test/product-options-ui.mjs"], {
      cwd: process.cwd() + "/../dinar",
      env: {
        ...process.env,
        OPT_WEB_BASE: web.baseUrl,
        OPT_COOKIE: buyer.cookie,
        OPT_CARD: card.cardId,
        OPT_IDS: JSON.stringify({ large: id("الحجم", "كبير"), family: id("الحجم", "عائلي"), cheese: id("إضافات", "جبنة شيدر"), sauce: id("إضافات", "صوص خاص"), lettuce: id("إضافات", "خس"), onion: id("إضافات", "بصل مكرمل") }),
        OPT_RESULT: resultPath,
      },
      timeout: 240_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    const report = JSON.parse(await readFile(resultPath, "utf8"));
    console.log("OPTIONS_BROWSER", JSON.stringify(report));
    assert.equal(report.failure, undefined, report.failure);
    assert.deepEqual(report.widths, [390, 1440]);
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.unexpectedExternalRequests, []);
    // The server's cart holds exactly what the card showed: one line, the chosen values, the server price.
    const cart = await request("/cart", "GET", undefined, buyer.cookie);
    assert.equal(cart.status, 200, cart.raw);
    const lines = cart.data.filter((item: any) => item.listingId === listingId);
    assert.equal(lines.length, 1);
    assert.deepEqual([...lines[0].selection].sort(), [id("الحجم", "كبير"), id("إضافات", "جبنة شيدر"), id("إضافات", "صوص خاص")].sort());
    assert.equal(lines[0].unitPrice, "4.250");
    assert.equal((await pool.query("select count(*)::int n from orders where buyer_id=$1", [buyer.id])).rows[0].n, 0, "no order from the card or the cart page");
  } finally {
    await web.stop();
    await unlink(resultPath).catch(() => undefined);
  }
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});
