/**
 * Contact-first release in the real web app (Chromium), against the real HTTP app and a disposable
 * loopback database with model calls blocked. The API side publishes a listing through the real
 * listing authority (three real photos, the seller's consented account number and one extra
 * number). The browser script (artifacts/dinar/test/contact-first-ui.mjs) is the buyer: search,
 * «تواصل مع البائع» in the conversation (gallery carousel, tel: links), the offer page's contact
 * button, and the buyer's own sale question — at 320, 390, 768 and 1440 px, Arabic and English.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { uploadListingPhoto } from "./listing-photo-fixture";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { and, eq } from "drizzle-orm";
import app from "../src/app";
import { db, negotiations, offers, pool, saleReports, users } from "@workspace/db";
import { getModelGatewayCallCount } from "../src/ai/model-gateway";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
requireSafeReplitDevelopmentDatabase("BDINAR_CONTACT_FIRST");
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";
delete process.env.BDINAR_COMMERCE_MODE; // the default release mode: CONTACT_FIRST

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
const phoneBase = 55_700_000 + ((Date.now() + process.pid) % 40_000);
let phoneOffset = 0;
async function register(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * phoneOffset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `CFB-${randomUUID().slice(0, 12)}!`;
  const registered = await request("/auth/register", "POST", {
    displayName: `Contact UI ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken,
  });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id, cookie: registered.cookie };
}

test("CFB-01 a buyer finds an offer, sees its photos, contacts the seller by tel: and answers the sale question in the real UI", async () => {
  const [seller, buyer] = await Promise.all(["Seller", "Buyer"].map(register));
  const run = randomUUID().slice(0, 6);
  const title = `مكنسة لاسلكية ${run}`;
  const created = await request("/listings", "POST", {
    title, description: `${title} — بحالة ممتازة مع الملحقات`, category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: "65", inventoryMode: "LIMITED", availableQuantity: 2, fulfilmentType: "PICKUP",
    imageUrl: UPLOADED_PHOTO,
    imageUrls: [UPLOADED_PHOTO, UPLOADED_PHOTO],
    contactSharing: { phone: true, whatsapp: false },
    extraContactPhones: ["0791234567"],
  }, seller.cookie);
  assert.equal(created.status, 201, created.raw);
  const listingId = created.data.id as string;
  const [stored] = await db.select({ data: offers.data }).from(offers).where(eq(offers.id, listingId));
  const photos = [stored!.data.imageUrl, ...(stored!.data.imageUrls ?? [])] as string[];
  assert.equal(new Set(photos).size, 3, "three different uploaded photos");
  const [account] = await db.select({ normalizedPhone: users.normalizedPhone }).from(users).where(eq(users.id, seller.id));

  const calls = getModelGatewayCallCount();
  const web = await startDinarBrowserTestWeb(origin);
  const runId = randomUUID().slice(0, 8);
  const resultPath = `/tmp/dinar-contact-first-ui-${runId}.json`;
  const shots = process.env.CF_SCREENSHOT_DIR || `/tmp/dinar-contact-first-shots-${runId}`;
  mkdirSync(shots, { recursive: true });
  let browserError: unknown;
  try {
    await execFileAsync(process.execPath, [`${process.cwd()}/../dinar/test/contact-first-ui.mjs`], {
      cwd: `${process.cwd()}/../dinar`,
      env: {
        ...process.env, CF_WEB_BASE: web.baseUrl, CF_API_ORIGIN: origin, CF_BUYER_COOKIE: buyer.cookie, CF_UI_RESULT_PATH: resultPath, CF_SCREENSHOT_DIR: shots,
        CF_TITLE: title, CF_LISTING_ID: listingId, CF_PHOTOS: JSON.stringify(photos), CF_SELLER_PHONE: account!.normalizedPhone!, CF_EXTRA_PHONE: "+962791234567",
      },
      timeout: 600_000,
      maxBuffer: 20 * 1024 * 1024,
    });
  } catch (error) {
    browserError = error;
  } finally {
    await web.stop();
  }
  const report = JSON.parse(readFileSync(resultPath, "utf8"));
  console.log(`CONTACT_FIRST_UI ${JSON.stringify({ steps: report.steps, failureView: report.failureView, checks: report.recorder.checks, pageErrors: report.recorder.pageErrors, consoleErrors: report.recorder.consoleErrors, externalRequests: report.recorder.externalRequests, overflow: report.recorder.horizontalOverflow, fallbacks: report.recorder.modelFallbacks, shots })}`);
  assert.equal(report.failure, null, report.failure ?? "");
  assert.equal(browserError, undefined, String(browserError));
  assert.deepEqual(report.recorder.pageErrors, []);
  assert.deepEqual(report.recorder.externalRequests, []);
  assert.equal(report.recorder.horizontalOverflow, 0);
  assert.equal(report.recorder.modelFallbacks.length, 0);
  assert.ok(report.recorder.checks.length >= 8, JSON.stringify(report.recorder.checks));

  // What the browser did is what the server recorded: one contact, the buyer's own «نعم».
  const [report_] = await db.select().from(saleReports).where(and(eq(saleReports.listingId, listingId), eq(saleReports.buyerId, buyer.id)));
  assert.ok(report_, "the contact opened one sale question");
  assert.equal(report_!.buyerAnswer, "YES", "the buyer's answer from the UI");
  assert.equal(report_!.sellerAnswer, null, "the seller has not answered: not «reported by both»");
  // Direct contact is a complete journey on its own: no negotiation or agreement was needed.
  const negotiationRows = await db.select({ id: negotiations.id }).from(negotiations).where(eq(negotiations.listingId, listingId));
  assert.equal(negotiationRows.length, 0, "contacting the seller never requires an in-chat negotiation or agreement");
  assert.equal(getModelGatewayCallCount(), calls, "no model call");
});
