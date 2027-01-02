/**
 * «جاسم روح بِع لي» on screen (Chromium, DINAR_SALES_AGENT): the seller's limits card, a buyer's
 * question and offer answered for the seller, the agreement's order card, the strip of someone who
 * searched and found nothing, and the seller's report. Nothing leaves the machine.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { eq } from "drizzle-orm";
import { db, listingPromotions, markets, pool, promotionProducts } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.BDINAR_COMMERCE_MODE;
process.env.DINAR_DIRECT_ORDERS = "true";
process.env.DINAR_JASSIM_ADS = "true";
process.env.DINAR_SALES_AGENT = "true";
process.env.DINAR_SALES_STORE_PACKAGE = "true";
process.env.DINAR_PAID_EXTRAS = "true";
const { default: app } = await import("../src/app");
app.locals.conversationModelGateway = {
  async proposeToolCall() {
    return { id: "c", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "إجابة عامة." }) };
  },
};
const { installWhopBilling } = await import("../src/lib/billing/whop");
// A mock provider: no network, no money.
installWhopBilling({ environment: "sandbox", apiKey: "test-key-not-real", webhookSecret: `ws_${"ab12".repeat(16)}`, accountId: "biz_JassimTest", plans: {} }, async () => ({ status: 404, json: null }));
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
const [seller, buyer, second, stranger] = await Promise.all(["بائع روح بع", "مشتري يفاوض", "مشترٍ يبحث", "غريب"].map(register));
const TOKEN = [...randomUUID().slice(0, 6)].map((char) => "قمزدلفنسعرطبكهوج"[parseInt(char, 16)] ?? "ق").join("");
async function publish(title: string, extra: object = {}) {
  const made = await request("/listings", "POST", { title, description: "ماكينة منزلية بحالة ممتازة. تأتي مع غطاء زجاجي", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice: "20.000", inventoryMode: "LIMITED", availableQuantity: 9, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321", ...extra }, seller!.cookie);
  assert.equal(made.status, 201, made.raw);
  return made.data.id as string;
}
const DAY = 86_400_000;
await db.insert(promotionProducts).values({ id: "sa-demand-7d", marketId: "JO", name: "روح بِع لي", priceMinor: 4_000, currencyCode: "JOD", durationDays: 7, placement: "DEMAND", productType: "DEMAND_CAPTURE", subjectKinds: ["LISTING"] } as any).onConflictDoNothing();
await db.insert(promotionProducts).values({ id: "sa-demand-30d", marketId: "JO", name: "روح بِع لي", priceMinor: 12_000, currencyCode: "JOD", durationDays: 30, placement: "DEMAND", productType: "DEMAND_CAPTURE", subjectKinds: ["LISTING"] } as any).onConflictDoNothing();
/** The paid service, as a finished payment leaves it. */
async function serve(listingId: string) {
  await db.insert(listingPromotions).values({ id: randomUUID(), listingId, sellerId: seller!.id, marketId: "JO", productId: "sa-demand-7d", productNameSnapshot: "روح بِع لي", categoryIdSnapshot: "other", priceMinorSnapshot: 4_000, currencyCodeSnapshot: "JOD", placementSnapshot: "DEMAND", productTypeSnapshot: "DEMAND_CAPTURE", durationDaysSnapshot: 7, status: "ACTIVE", paymentStatus: "SIMULATION_CAPTURED", startsAt: new Date(Date.now() - 1000), expiresAt: new Date(Date.now() + 7 * DAY) } as any);
}
await test("SAB-01 the seller's card, the buyer's bargain and the searcher's strip", async () => {
  const id = await publish(`ماكينة قهوة ${TOKEN}`);
  await serve(id);
  await publish(`خزانة كتب ${TOKEN}`, { unitPrice: "120.000" });
  const started = await request("/ai/conversations", "POST", {}, second!.cookie);
  await request(`/ai/conversations/${started.data.id}/turns`, "POST", { message: `ابحث عن طابعة ${TOKEN}ية` }, second!.cookie);
  await publish(`طابعة ${TOKEN}ية مكتبية`);
  const web = await startDinarBrowserTestWeb(base.slice(0, -4));
  const shots = process.env.DINAR_OD_SHOTS || `/tmp/dinar-sales-agent-${randomUUID().slice(0, 6)}`;
  mkdirSync(shots, { recursive: true });
  let browserError: unknown;
  try {
    await promisify(execFile)(process.execPath, [`${process.cwd()}/../dinar/test/sales-agent-ui.mjs`], {
      cwd: `${process.cwd()}/../dinar`,
      env: { ...process.env, SA_WEB_BASE: web.baseUrl, SA_API_ORIGIN: base.slice(0, -4), SA_SELLER: seller!.cookie, SA_BUYER: buyer!.cookie, SA_SEARCHER: second!.cookie, SA_TITLE: `ماكينة قهوة ${TOKEN}`, SA_PLAIN: `خزانة كتب ${TOKEN}`, SA_SHOTS: shots },
      timeout: 400_000, maxBuffer: 20 * 1024 * 1024,
    });
  } catch (error) { browserError = error; } finally { await web.stop(); }
  const report = JSON.parse(readFileSync(`${shots}/result.json`, "utf8"));
  console.log(`SALES_AGENT_UI ${JSON.stringify(report)}`);
  assert.equal(report.failure, null, report.failure ?? "");
  assert.equal(browserError, undefined, String(browserError));
  assert.deepEqual([report.pageErrors, report.externalRequests, report.modelFallbacks], [[], [], []]);
});

server.close();
await pool.end();
