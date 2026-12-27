/**
 * The whole direct order in the real web app (Chromium) against the real HTTP app and a disposable
 * loopback database: a buyer, a seller and an independent driver, each in their own browser session
 * (artifacts/dinar/test/order-delivery-ui.mjs). Nothing is mocked and nothing leaves the machine.
 */
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, driverProfiles, markets, orderDeliveries, orders, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.BDINAR_COMMERCE_MODE;
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";
process.env.DINAR_DIRECT_ORDERS = "true";
process.env.DINAR_MY_PLACE = "true";
process.env.DINAR_CONNECT_ENABLED = "true";
process.env.DINAR_CONNECT_LIVE_CALLS = "true";
process.env.DINAR_CONNECT_VAULT_KEY = randomBytes(32).toString("base64");
const { default: app } = await import("../src/app");
const { company, stubCompanySystem } = await import("./delivery-company-fixture");
const { setOrderDeliveryNetworkForTests } = await import("../src/lib/order-delivery");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.49.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 56_600_000 + ((Date.now() + process.pid) % 90_000);
let offset = 0;
async function register(name: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Direct-${randomUUID().slice(0, 10)}!`;
  const created = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(created.status, 201, created.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, created.cookie)).status, 200);
  return { id: created.data.user.id as string, cookie: created.cookie };
}
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const [seller, buyer, driver, office] = await Promise.all(["بائع التوصيل", "مشتري التوصيل", "سائق التوصيل", "صاحب الشركة"].map(register));
const TOKEN = [...randomUUID().slice(0, 6)].map((char) => "قمزدلفنسعرطبكهوج"[parseInt(char, 16)] ?? "ق").join("");
async function publish(title: string, fulfilmentType: "PICKUP" | "DELIVERY" | "SERVICE", extra: object = {}) {
  const made = await request("/listings", "POST", { title: `${title} ${TOKEN}`, description: "منتج للاختبار فقط من المجموعة", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice: "10.000", inventoryMode: "LIMITED", availableQuantity: 5, fulfilmentType, imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321", ...extra }, seller!.cookie);
  assert.equal(made.status, 201, made.raw);
  return made.data.id as string;
}


await test("ODB-01 buy, accept, deliver and close: every step by the person's own taps", async () => {
  const run = randomUUID().slice(0, 6);
  const [delivered, collected, shipped] = [await publish("طرد هدايا", "DELIVERY"), await publish("كرسي مكتب", "PICKUP"), await publish("طقم فناجين", "DELIVERY")];
  const { sent, network } = stubCompanySystem((path) => (path.endsWith("/quote") ? { price: "1.500", currency: "JOD", eta: "40 دقيقة" } : path.endsWith("/track") ? { status: "out for delivery" } : { trackingNumber: "TRK-77" }));
  setOrderDeliveryNetworkForTests(network);
  const read = (path: string, queryParams: string[]) => ({ protocol: "OPENAPI", method: "GET", path, pathParams: [], queryParams, body: false });
  await company(office!, "شركة السهم للشحن", [
    { name: "quote", capability: "READ", properties: ["dropoffCity", ["weight", { type: "number" }]], required: ["dropoffCity", "weight"], operation: read("/quote", ["dropoffCity", "weight"]) },
    { name: "createShipment", capability: "CREATE", properties: ["deliveryAddress", "customerPhone", ["weight", { type: "number" }]], required: ["deliveryAddress", "customerPhone", "weight"], operation: { protocol: "OPENAPI", method: "POST", path: "/shipments", pathParams: [], queryParams: [], body: true } },
    { name: "track", capability: "TRACK", properties: ["trackingNumber"], required: ["trackingNumber"], operation: read("/track", ["trackingNumber"]) },
  ]);
  await db.insert(driverProfiles).values({ id: randomUUID(), userId: driver!.id, marketId: "JO", status: "APPROVED", availability: "AVAILABLE", serviceCity: "عمان", vehicleType: "CAR", deliveryPriceNote: "2 دينار داخل عمان", publicPhone: "+962790000777", publicPhoneConsentAt: new Date() });
  const web = await startDinarBrowserTestWeb(base.slice(0, -4));
  const shots = process.env.DINAR_OD_SHOTS || `/tmp/dinar-order-delivery-${run}`;
  mkdirSync(shots, { recursive: true });
  let browserError: unknown;
  try {
    await promisify(execFile)(process.execPath, [`${process.cwd()}/../dinar/test/order-delivery-ui.mjs`], {
      cwd: `${process.cwd()}/../dinar`,
      env: { ...process.env, OD_WEB_BASE: web.baseUrl, OD_API_ORIGIN: base.slice(0, -4), OD_BUYER: buyer!.cookie, OD_SELLER: seller!.cookie, OD_DRIVER: driver!.cookie, OD_TOKEN: TOKEN, OD_LISTING: delivered, OD_SHOTS: shots },
      timeout: 600_000, maxBuffer: 20 * 1024 * 1024,
    });
  } catch (error) {
    browserError = error;
  } finally {
    await web.stop();
  }
  const report = JSON.parse(readFileSync(`${shots}/result.json`, "utf8"));
  console.log(`ORDER_DELIVERY_UI ${JSON.stringify(report)}`);
  assert.equal(report.failure, null, report.failure ?? "");
  assert.equal(browserError, undefined, String(browserError));
  assert.deepEqual([report.pageErrors, report.externalRequests, report.modelFallbacks], [[], [], []]);
  const rows = await db.select({ status: orders.status, data: orders.data, carried: orderDeliveries.status, payer: orderDeliveries.payer }).from(orders).leftJoin(orderDeliveries, eq(orderDeliveries.orderId, orders.id)).where(eq(orders.buyerId, buyer!.id));
  const of = (id: string) => rows.filter((row) => (row.data as any).listingId === id).map((row) => [row.status, row.carried, row.payer]);
  assert.deepEqual([of(delivered), of(collected)], [[["COMPLETED", "DELIVERED", "SELLER"]], [["COMPLETED", "DELIVERED", "BUYER"]]]);
  assert.deepEqual(of(shipped).map((row) => row.slice(1)), [["REQUESTED", "SELLER"]]);
  assert.equal(JSON.parse(sent.find((call) => call.path.includes("/shipments"))!.body).weight, 3);
});

server.close();
await pool.end();
