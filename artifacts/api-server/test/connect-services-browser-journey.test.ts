/**
 * A delivery company connects its own system by itself, in cards of the one conversation (Chromium), and Jassim
 * then uses it for a customer's order: registration, site proof, service, Jassim's review, key, reading
 * its services, consent, a trial call, then the order's carrier list, request and tracking. A second
 * business with no system takes requests by link. The tools are never written to the database here.
 * The only stubs are the company's own system and DNS; nothing leaves the machine.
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
import { aiUiBlocks, businessProfiles, connectPartners, connectTools, db, markets, messages, pool, users } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.BDINAR_COMMERCE_MODE;
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";
process.env.DINAR_DIRECT_ORDERS = "true";
process.env.DINAR_MY_PLACE = "true";
process.env.DINAR_CONNECT_ENABLED = "true";
process.env.DINAR_CONNECT_LIVE_CALLS = "true";
process.env.DINAR_CONNECT_STORE_LINK = "true";
process.env.DINAR_CONNECT_LINK_FLOW = "true";
process.env.DINAR_CONNECT_VAULT_KEY = randomBytes(32).toString("base64");
const { default: app } = await import("../src/app");
const { ConnectNetwork } = await import("../src/connect/network");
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
const [seller, buyer, admin, office, kiosk] = await Promise.all(["بائع التوصيل", "مشتري التوصيل", "مراجع كونكت", "صاحب الشركة", "صاحب مكتب"].map(register));
await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin!.id));
const TOKEN = [...randomUUID().slice(0, 6)].map((char) => "قمزدلفنسعرطبكهوج"[parseInt(char, 16)] ?? "ق").join("");
async function publish(title: string, fulfilmentType: "PICKUP" | "DELIVERY" | "SERVICE", extra: object = {}) {
  const made = await request("/listings", "POST", { title: `${title} ${TOKEN}`, description: "منتج للاختبار فقط من المجموعة", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice: "10.000", inventoryMode: "LIMITED", availableQuantity: 5, fulfilmentType, imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321", ...extra }, seller!.cookie);
  assert.equal(made.status, 201, made.raw);
  return made.data.id as string;
}



const HOST = "ship.sahm.example";
const seen: { method: string; path: string; key: string | null; body: string }[] = [];
const string = { type: "string" };
const query = (name: string) => ({ name, in: "query", required: true, schema: string });
const openapi = { openapi: "3.0.0", info: { title: "sahm", version: "1" }, paths: {
  "/v1/quote": { get: { operationId: "deliveryQuote", parameters: [query("dropoffCity")] } },
  "/v1/track": { get: { operationId: "trackShipment", "x-jassim-capability": "TRACK", parameters: [query("trackingNumber")] } },
  "/v1/shipments": { post: { operationId: "createShipment", requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: { deliveryAddress: string, customerPhone: string }, required: ["deliveryAddress", "customerPhone"] } } } } } },
} };
const records = new Map<string, string[][]>();
const dns = { async lookup() { return [{ address: "1.1.1.1", family: 4 as const }]; }, async resolveTxt(name: string) { return records.get(name) ?? []; } };
const network = new ConnectNetwork({ dns, transport: async (call: any) => {
  const url = new URL(call.url);
  const key = call.headers.get("authorization");
  seen.push({ method: call.method, path: decodeURIComponent(url.pathname + url.search), key, body: await call.text() });
  if (url.pathname === "/openapi.json") return Response.json(openapi);
  if (key !== "Bearer sahm-key-1") return Response.json({ error: "unauthorized" }, { status: 401 });
  if (url.pathname.endsWith("/quote")) return Response.json({ price: "1.750", currency: "JOD", eta: "35 دقيقة" });
  if (url.pathname.endsWith("/track")) return Response.json({ status: "out for delivery" });
  if (url.pathname.endsWith("/shipments")) return Response.json({ trackingNumber: "SAHM-1" });
  return Response.json({ error: "not found" }, { status: 404 });
} } as any);
app.locals.connectDns = dns;
app.locals.connectNetwork = network;
setOrderDeliveryNetworkForTests(network);

/** The business's identity review and the site's DNS proof have their own suite (connect-partners). */
async function partnerOf(who: { id: string; cookie: string }, name: string, hostname: string) {
  const made = await request("/business/profiles", "POST", { displayName: name, categoryKey: "OTHER", idempotencyKey: randomUUID() }, who.cookie);
  assert.equal(made.status, 201, made.raw);
  await db.update(businessProfiles).set({ verificationStatus: "VERIFIED", verifiedAt: new Date(), verifiedBy: admin!.id } as any).where(eq(businessProfiles.id, made.data.business.id));
  const partner = await request("/connect/partners", "POST", { businessId: made.data.business.id }, who.cookie);
  assert.equal(partner.status, 201, partner.raw);
  const site = await request(`/connect/partners/${partner.data.id}/sites`, "POST", { hostname }, who.cookie);
  records.set(site.data.challenge.recordName, [[site.data.challenge.value]]);
  assert.equal((await request(`/connect/sites/${site.data.id}/verify`, "POST", {}, who.cookie)).data.status, "VERIFIED");
  await db.update(connectPartners).set({ status: "APPROVED" }).where(eq(connectPartners.id, partner.data.id));
  return partner.data.id as string;
}
const ADDRESS = { city: "عمان", area: "الجبيهة", details: "شارع الاختبار 5" };
async function acceptedOrder() {
  const listingId = await publish("طرد كتب", "DELIVERY");
  const placed = await request("/direct-orders", "POST", { listingId, ref: randomUUID(), quantity: 1, method: "CASH_IN_PERSON", phone: "+962790000555", expectedSubtotalMinor: 10_000, address: ADDRESS }, buyer!.cookie);
  assert.equal(placed.status, 201, placed.raw);
  assert.equal((await request(`/direct-orders/${placed.data.orderId}/accept`, "POST", {}, seller!.cookie)).status, 200);
  return placed.data.orderId as string;
}

await test("CSB-00 pure: a company asking to connect is not a driver, a customer or a shopper", async () => {
  const { connectServiceIntent } = await import("../src/ai/connect-merchant-turn");
  for (const said of ["عندي شركة توصيل وأريد أربطها بجاسم", "كيف أربط شركة شحن", "اربط شركة التوصيل حقي", "شركتي للتوصيل أبي أربطها", "خدمات شركتي", "أضف خدمة لشركتي", "افتح خدمات شركتي في كونكت"]) assert.equal(connectServiceIntent(said), true, said);
  for (const said of ["سجّل شركة توصيل باسم الريح في عمان", "خدمات", "خدمات تنظيف", "أبي خدمة توصيل", "أريد تسجيل شركة توصيل", "أريد أسجل سائق في شركة توصيل", "أبي شركة توصيل من عمان إلى إربد", "كم سعر شركة التوصيل", "سجّل نشاطي التجاري", "اربط متجري", "أريد أسجل كسائق"]) assert.equal(connectServiceIntent(said), false, said);
});

await test("CSB-01 a company opens its own services in the conversation and Jassim uses them for a customer", async () => {
  const [company, office2] = [await partnerOf(office!, `شركة السهم ${TOKEN}`, HOST), await partnerOf(kiosk!, `مكتب البرق ${TOKEN}`, "barq.example")];
  const web = await startDinarBrowserTestWeb(base.slice(0, -4));
  const shots = process.env.DINAR_OD_SHOTS || `/tmp/dinar-connect-services-${randomUUID().slice(0, 6)}`;
  mkdirSync(shots, { recursive: true });
  let browserError: unknown;
  try {
    await promisify(execFile)(process.execPath, [`${process.cwd()}/../dinar/test/connect-services-ui.mjs`], {
      cwd: `${process.cwd()}/../dinar`,
      env: { ...process.env, CS_WEB_BASE: web.baseUrl, CS_API_ORIGIN: base.slice(0, -4), CS_OWNER: office!.cookie, CS_STARTER: buyer!.cookie, CS_KIOSK: kiosk!.cookie, CS_ADMIN: admin!.cookie, CS_HOST: HOST, CS_SHOTS: shots },
      timeout: 600_000, maxBuffer: 20 * 1024 * 1024,
    });
  } catch (error) {
    browserError = error;
  } finally {
    await web.stop();
  }
  const report = JSON.parse(readFileSync(`${shots}/result.json`, "utf8"));
  console.log(`CONNECT_SERVICES_UI ${JSON.stringify(report)}`);
  assert.equal(report.failure, null, report.failure ?? "");
  assert.equal(browserError, undefined, String(browserError));
  assert.deepEqual([report.pageErrors, report.externalRequests, report.modelFallbacks], [[], [], []]);
  assert.ok(!JSON.stringify(report).includes("sahm-key-1"));
  // The key went from its field to the vault: no message or card of any conversation holds it.
  const kept = JSON.stringify([await db.select({ body: messages.body }).from(messages), await db.select({ payload: aiUiBlocks.payload }).from(aiUiBlocks)]);
  assert.ok(kept.includes("connectServices") && !/sahm-key-1|wrong-key/u.test(kept));
  // The company closed nothing and opened exactly what it consented to.
  const tools = await db.select({ name: connectTools.name, status: connectTools.status, read: connectTools.publicRead, write: connectTools.customerWrite }).from(connectTools);
  assert.deepEqual(tools.map((tool) => [tool.name, tool.status, tool.read || tool.write]).sort(), [["createShipment", "AUTHORIZED", true], ["deliveryQuote", "AUTHORIZED", true], ["placeRequest", "AUTHORIZED", true], ["trackShipment", "AUTHORIZED", true]]);
  assert.equal(seen.some((call) => call.method === "POST"), false, "connecting sends no order");

  const id = await acceptedOrder();
  const listed = await request(`/direct-orders/${id}/carriers`, "GET", undefined, seller!.cookie);
  const option = listed.data.options.find((item: any) => item.id === `c:${company}`);
  assert.deepEqual([option?.kind, option?.fee], ["SYSTEM", "السعر 1.750 JOD، المدة 35 دقيقة"], listed.raw);
  assert.equal(listed.data.options.find((item: any) => item.id === `c:${office2}`)?.kind, "LINK", listed.raw);
  assert.equal(listed.data.suggested.id, `c:${company}`, "Jassim suggests the company whose fee is known");
  const asked = await request(`/direct-orders/${id}/carrier`, "POST", { option: `c:${company}` }, seller!.cookie);
  assert.deepEqual([asked.status, asked.data.carrier?.current?.tracking], [201, "SAHM-1"], asked.raw);
  const shipment = seen.filter((call) => call.method === "POST");
  assert.equal(shipment.length, 1);
  assert.match(shipment[0]!.body, /الجبيهة/u);
  const other = await acceptedOrder();
  const linked = await request(`/direct-orders/${other}/carrier`, "POST", { option: `c:${office2}` }, seller!.cookie);
  assert.deepEqual([linked.status, linked.data.carrier?.current?.kind], [201, "LINK"], linked.raw);
});

server.close();
await pool.end();
