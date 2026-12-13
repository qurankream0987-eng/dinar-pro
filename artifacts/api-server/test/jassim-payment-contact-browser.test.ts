/**
 * JassimAI 1.0 «الدفع والتواصل مع البائع» in the real web app (Chromium) against the real HTTP app
 * and a disposable loopback database, model calls blocked. Two listings are published through the
 * real authority with photos uploaded to Jassim: one whose seller declared CliQ + cash with a shared
 * CliQ alias, one with nothing declared. The browser script (artifacts/dinar/test/payment-contact-ui.mjs)
 * is the buyer at 390 and 1440 px.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { promisify } from "node:util";
import { eq } from "drizzle-orm";
import { localObjectStorage } from "./local-object-storage";
import app from "../src/app";
import { db, orders, pool, users } from "@workspace/db";
import { getModelGatewayCallCount } from "../src/ai/model-gateway";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { uploadListingPhoto } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_CONTACT_FIRST");
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";
delete process.env.BDINAR_COMMERCE_MODE; // the default release mode: CONTACT_FIRST

const execFileAsync = promisify(execFile);
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => { server.close(); await pool.end(); await localObjectStorage?.close(); });
let ipSequence = 0;

async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  const response = await fetch(`${origin}/api${path}`, {
    method,
    headers: {
      ...(method !== "GET" ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.51.101.${(ipSequence++ % 250) + 1}` } : {}),
    },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const raw = await response.text();
  let data: any;
  try { data = raw ? JSON.parse(raw) : undefined; } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 55_991_000 + ((Date.now() + process.pid) % 900);
let phoneOffset = 0;
async function register(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * phoneOffset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `PCB-${randomUUID().slice(0, 12)}!`;
  const registered = await request("/auth/register", "POST", {
    displayName: `Payment UI ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken,
  });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id, cookie: registered.cookie };
}

test("PCB-01 a buyer sees the seller-declared payment methods, the approved number with call and copy, and no invented method, at 390 and 1440", async () => {
  const [seller, buyer] = await Promise.all(["Seller", "Buyer"].map(register));
  const run = randomUUID().slice(0, 6);
  const publish = async (title: string, extra: Record<string, unknown>) => {
    const photo = await uploadListingPhoto(`${origin}/api`, seller.cookie);
    const created = await request("/listings", "POST", {
      title, description: `${title} — بحالة ممتازة مع الملحقات`, category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
      attributes: {}, unitPrice: "65", inventoryMode: "LIMITED", availableQuantity: 2, fulfilmentType: "PICKUP",
      imageUrl: photo, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, ...extra,
    }, seller.cookie);
    assert.equal(created.status, 201, created.raw);
    return created.data.id as string;
  };
  const declaredTitle = `خلاط كهربائي ${run}`;
  const plainTitle = `مروحة سقف ${run}`;
  const declaredId = await publish(declaredTitle, { acceptedPayments: { methods: ["CLIQ", "CASH"], note: "اسم كليك: AHMAD22" } });
  const plainId = await publish(plainTitle, {});
  const [account] = await db.select({ normalizedPhone: users.normalizedPhone }).from(users).where(eq(users.id, seller.id));

  const calls = getModelGatewayCallCount();
  const web = await startDinarBrowserTestWeb(origin);
  const runId = randomUUID().slice(0, 8);
  const resultPath = `/tmp/dinar-payment-contact-ui-${runId}.json`;
  const shots = process.env.PC_SCREENSHOT_DIR || `/tmp/dinar-payment-contact-shots-${runId}`;
  mkdirSync(shots, { recursive: true });
  let browserError: unknown;
  try {
    await execFileAsync(process.execPath, [`${process.cwd()}/../dinar/test/payment-contact-ui.mjs`], {
      cwd: `${process.cwd()}/../dinar`,
      env: {
        ...process.env, PC_WEB_BASE: web.baseUrl, PC_API_ORIGIN: origin, PC_BUYER_COOKIE: buyer.cookie, PC_UI_RESULT_PATH: resultPath, PC_SCREENSHOT_DIR: shots,
        PC_DECLARED_TITLE: declaredTitle, PC_DECLARED_ID: declaredId, PC_PLAIN_TITLE: plainTitle, PC_PLAIN_ID: plainId, PC_SELLER_PHONE: account!.normalizedPhone!,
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
  console.log(`PAYMENT_CONTACT_UI ${JSON.stringify({ steps: report.steps, failureView: report.failureView, checks: report.recorder.checks, pageErrors: report.recorder.pageErrors, externalRequests: report.recorder.externalRequests, shots })}`);
  assert.equal(report.failure, null, report.failure ?? "");
  assert.equal(browserError, undefined, String(browserError));
  assert.deepEqual(report.recorder.pageErrors, []);
  assert.deepEqual(report.recorder.externalRequests, []);
  assert.equal(report.recorder.horizontalOverflow, 0);
  assert.ok(report.recorder.checks.length >= 5, JSON.stringify(report.recorder.checks));
  // Contacting the seller moved no money and created no order.
  assert.equal((await db.select().from(orders).where(eq(orders.buyerId, buyer.id))).length, 0);
  assert.equal(getModelGatewayCallCount(), calls, "no model call");
});
