/**
 * Core readiness — entity cards in the real web app (Chromium), against the real HTTP app and a
 * disposable loopback database with model calls blocked. The API side creates published,
 * verified businesses through the business and listing authorities; the browser script
 * (artifacts/dinar/test/core-entity-cards-ui.mjs) types the requests and checks what is shown.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import app from "../src/app";
import { businessOperatingProfiles, businessProfiles, db, markets, pool, users } from "@workspace/db";
import { resolveMarket } from "../src/lib/markets";
import { createBusinessDraft, getOwnBusiness, setBusinessPublication, updateBusinessProfile } from "../src/lib/business-profiles";
import { publishBusinessDraft } from "../src/lib/business-catalog";
import { getModelGatewayCallCount } from "../src/ai/model-gateway";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

import { UPLOADED_PHOTO, resolveUploadedPhotos, storedPublicListingPhoto } from "./listing-photo-fixture";
requireSafeReplitDevelopmentDatabase("BDINAR_CORE_ENTITY_CARDS");
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";

const execFileAsync = promisify(execFile);
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => { server.close(); await pool.end(); });
let ipSequence = 0;

async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(`${origin}/api${path}`, {
    method,
    headers: {
      ...(method !== "GET" ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.51.100.${(ipSequence++ % 250) + 1}` } : {}),
    },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const raw = await response.text();
  let data: any;
  try { data = raw ? JSON.parse(raw) : undefined; } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 55_500_000 + ((Date.now() + process.pid) % 40_000);
let phoneOffset = 0;
async function register(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * phoneOffset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `CEB-${randomUUID().slice(0, 12)}!`;
  const registered = await request("/auth/register", "POST", {
    displayName: `Core UI ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken,
  });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id, cookie: registered.cookie };
}

test("CEB-01 a buyer finds a clinic, a restaurant and an English result as entity cards in the real UI", async () => {
  const [row] = await db.select().from(markets).where(eq(markets.id, "JO"));
  const JO = await resolveMarket(row!);
  const [reviewer, clinicOwner, restaurantOwner, privateOwner, buyer] = await Promise.all(["Reviewer", "Clinic", "Restaurant", "Private", "Buyer"].map(register));
  const make = async (owner: Actor, spec: { name: string; category: string; type: "RESTAURANT" | "SHOP" | "SERVICE_PROVIDER"; description: string; area: string; phone?: string; visibility?: "PUBLIC" | "PRIVATE"; services: Array<[string, string]> }) => {
    const { business } = await createBusinessDraft(owner.id, JO, { displayName: spec.name, categoryKey: spec.category, description: spec.description, address: { city: "عمان", area: spec.area }, idempotencyKey: `ceb-${randomUUID()}` });
    await db.update(businessProfiles).set({ verificationStatus: "VERIFIED", verifiedAt: new Date(), verifiedBy: reviewer.id }).where(eq(businessProfiles.id, business.id));
    {
      // Contact-first release: every public business carries a real photo and a consented phone.
      const current = await getOwnBusiness(owner.id, JO, business.id);
      await updateBusinessProfile(owner.id, JO, business.id, {
        expectedRevision: current.revision,
        photos: [`https://images.example.test/business-${encodeURIComponent(spec.area)}.jpg`],
        ...(spec.phone ? { contact: { phone: spec.phone, ...(spec.visibility ? { phoneVisibility: spec.visibility } : {}) } } : {}),
      });
    }
    await setBusinessPublication(owner.id, JO, business.id, true);
    const operatingId = randomUUID();
    await db.insert(businessOperatingProfiles).values({ id: operatingId, d2BusinessId: business.id, ownerUserId: owner.id, marketId: "JO", businessType: spec.type, displayName: spec.name, description: spec.description, status: "ACTIVE", profile: {} });
    const [ownerRow] = await db.select().from(users).where(eq(users.id, owner.id));
    for (const [title, price] of spec.services)
      await publishBusinessDraft({ businessId: operatingId, actor: ownerRow!, market: JO, idempotencyKey: randomUUID(), body: { title, description: `وصف ${title} كما أعلنه النشاط`, category: "أخرى", categoryId: "other", area: "عمان", attributes: {}, unitPrice: price, inventoryMode: "UNLIMITED", fulfilmentType: "PICKUP", imageUrl: await storedPublicListingPhoto(owner.id), imageUrls: [], contactSharing: { phone: true, whatsapp: false } } });
  };
  await make(clinicOwner, { name: "عيادة الابتسامة لطب الأسنان", category: "CLINIC", type: "SERVICE_PROVIDER", description: "عيادة أسنان: تنظيف وحشوات", area: "عبدون", phone: "0791234567", visibility: "PUBLIC", services: [["تنظيف أسنان", "25.000"], ["حشوة تجميلية", "40.000"]] });
  await make(restaurantOwner, { name: "مطعم الياسمين", category: "RESTAURANT", type: "RESTAURANT", description: "مشاوي ومقبلات شامية", area: "جبل عمان", phone: "0790001111", visibility: "PUBLIC", services: [["مشاوي مشكلة", "8.500"]] });
  await make(privateOwner, { name: "عيادة الهدوء للأسنان", category: "CLINIC", type: "SERVICE_PROVIDER", description: "عيادة أسنان عائلية", area: "خلدا", phone: "0781112233", visibility: "PUBLIC", services: [["كشف", "10.000"]] });
  // The second clinic withdraws consent after publishing: its number disappears at once, and with it
  // the public card (contact-first release: no public card without a consented phone).
  const [second] = await db.select().from(businessProfiles).where(eq(businessProfiles.displayName, "عيادة الهدوء للأسنان"));
  await updateBusinessProfile(privateOwner.id, JO, second!.id, { expectedRevision: second!.revision, contact: { phone: "0781112233", phoneVisibility: "PRIVATE" } });

  const calls = getModelGatewayCallCount();
  const web = await startDinarBrowserTestWeb(origin);
  const runId = randomUUID().slice(0, 8);
  const resultPath = `/tmp/dinar-core-entity-ui-${runId}.json`;
  const shots = process.env.CE_SCREENSHOT_DIR || `/tmp/dinar-core-entity-shots-${runId}`;
  mkdirSync(shots, { recursive: true });
  let browserError: unknown;
  try {
    await execFileAsync(process.execPath, [`${process.cwd()}/../dinar/test/core-entity-cards-ui.mjs`], {
      cwd: `${process.cwd()}/../dinar`,
      env: { ...process.env, CE_WEB_BASE: web.baseUrl, CE_API_ORIGIN: origin, CE_BUYER_COOKIE: buyer.cookie, CE_UI_RESULT_PATH: resultPath, CE_SCREENSHOT_DIR: shots },
      timeout: 600_000,
      maxBuffer: 20 * 1024 * 1024,
    });
  } catch (error) {
    browserError = error;
  } finally {
    await web.stop();
  }
  const report = JSON.parse(readFileSync(resultPath, "utf8"));
  console.log(`CORE_ENTITY_UI ${JSON.stringify({ cards: report.cards, profilePage: report.profilePage, checks: report.recorder.checks, pageErrors: report.recorder.pageErrors, consoleErrors: report.recorder.consoleErrors, externalRequests: report.recorder.externalRequests, overflow: report.recorder.horizontalOverflow, fallbacks: report.recorder.modelFallbacks, shots })}`);
  assert.equal(report.failure, null, report.failure ?? "");
  assert.equal(browserError, undefined, String(browserError));
  assert.deepEqual(report.recorder.pageErrors, []);
  assert.deepEqual(report.recorder.externalRequests, []);
  assert.equal(report.recorder.horizontalOverflow, 0);
  assert.equal(report.recorder.modelFallbacks.length, 0);
  assert.ok(report.recorder.checks.length >= 10, JSON.stringify(report.recorder.checks));
  assert.ok(JSON.stringify(report.cards).includes("tel:+962791234567"));
  assert.equal(JSON.stringify(report).includes("+962781112233"), false, "a withdrawn number is never shown");
  assert.equal(getModelGatewayCallCount(), calls, "no model call");
});
