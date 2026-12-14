/**
 * H8 — JassimAI 1.0 acceptance journeys (A–N and 1–15) in the real web app, against the real HTTP
 * app and a disposable loopback database, model calls blocked, default CONTACT_FIRST mode. The API
 * side publishes real offers through the listing authority (photos and consented phone); the
 * browser script (artifacts/dinar/test/jassimai-acceptance-ui.mjs) is the buyer and the seller.
 * The matrix of every journey (PASS/FAIL, what was seen) is written to AJ_MATRIX_PATH for evidence.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { promisify } from "node:util";
import app from "../src/app";
import { pool } from "@workspace/db";
import { getModelGatewayCallCount } from "../src/ai/model-gateway";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_CONTACT_FIRST");
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";
delete process.env.BDINAR_COMMERCE_MODE;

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
const phoneBase = 55_981_000 + ((Date.now() + process.pid) % 18_000);
let phoneOffset = 0;
async function register(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * phoneOffset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `AJ-${randomUUID().slice(0, 12)}!`;
  const registered = await request("/auth/register", "POST", {
    displayName: `Acceptance ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken,
  });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id, cookie: registered.cookie };
}

/** Journeys this release must pass in the browser; the rest are reported in the matrix. */
const REQUIRED = ["J4", "J13", "J12", "F", "N", "J15", "K"];

test("AJ-01 JassimAI 1.0 acceptance journeys in the real UI (390 and 1440, RTL)", async () => {
  const [seller, buyer] = await Promise.all(["Seller", "Buyer"].map(register));
  const tag = randomUUID().replace(/[^a-z]/g, "").slice(0, 5) || "zq";
  const offer = async (title: string, price: string, category: string, categoryId: string, extra: Record<string, unknown> = {}) => {
    const created = await request("/listings", "POST", {
      title, description: `${title} بحالة ممتازة، مع العلبة والشاحن الأصلي`, category, categoryId, area: "خلدا", city: "عمان",
      attributes: {}, unitPrice: price, inventoryMode: "LIMITED", availableQuantity: 1, fulfilmentType: "PICKUP",
      imageUrl: UPLOADED_PHOTO, imageUrls: [],
      contactSharing: { phone: true, whatsapp: false }, ...extra,
    }, seller.cookie);
    assert.equal(created.status, 201, created.raw);
    return created.data.id as string;
  };
  const titles = {
    samsung: `جوال سامسونج ${tag}`,
    xiaomi: `جوال شاومي ${tag}`,
    iphone: `جوال ايفون ${tag}`,
    vacuum: `مكنسة لاسلكية ${tag}`,
  };
  const ids = {
    tag,
    samsung: await offer(titles.samsung, "180", "إلكترونيات", "electronics", { attributes: { brand: "سامسونج" } }),
    xiaomi: await offer(titles.xiaomi, "140", "إلكترونيات", "electronics", { attributes: { brand: "شاومي" } }),
    iphone: await offer(titles.iphone, "320", "إلكترونيات", "electronics", { attributes: { brand: "ابل" } }),
    vacuum: await offer(titles.vacuum, "65", "أخرى", "other"),
  };

  const calls = getModelGatewayCallCount();
  const web = await startDinarBrowserTestWeb(origin);
  const runId = randomUUID().slice(0, 8);
  const resultPath = `/tmp/jassimai-acceptance-${runId}.json`;
  const shots = process.env.AJ_SHOTS || `/tmp/jassimai-acceptance-shots-${runId}`;
  mkdirSync(shots, { recursive: true });
  let browserError: unknown;
  try {
    await execFileAsync(process.execPath, [`${process.cwd()}/../dinar/test/jassimai-acceptance-ui.mjs`], {
      cwd: `${process.cwd()}/../dinar`,
      env: {
        ...process.env, AJ_WEB_BASE: web.baseUrl, AJ_API_ORIGIN: origin, AJ_RESULT_PATH: resultPath, AJ_SHOTS: shots,
        AJ_BUYER_COOKIE: buyer.cookie, AJ_SELLER_COOKIE: seller.cookie, AJ_IDS: JSON.stringify(ids), AJ_TITLES: JSON.stringify(titles),
      },
      timeout: 900_000,
      maxBuffer: 20 * 1024 * 1024,
    });
  } catch (error) {
    browserError = error;
  } finally {
    await web.stop();
  }
  const report = JSON.parse(readFileSync(resultPath, "utf8"));
  if (process.env.AJ_MATRIX_PATH) writeFileSync(process.env.AJ_MATRIX_PATH, JSON.stringify(report.journeys, null, 2));
  console.log(`JASSIMAI_ACCEPTANCE ${JSON.stringify({ journeys: report.journeys, fatal: report.fatal, pageErrors: report.recorder.pageErrors, externalRequests: report.recorder.externalRequests, overflow: report.recorder.horizontalOverflow, fallbacks: report.recorder.modelFallbacks })}`);
  assert.equal(report.fatal, null, report.fatal ?? "");
  assert.equal(browserError, undefined, String(browserError));
  const failed = report.journeys.filter((entry: any) => REQUIRED.includes(entry.id) && entry.status !== "PASS");
  assert.deepEqual(failed, [], "required journeys");
  assert.deepEqual(report.recorder.pageErrors, []);
  assert.deepEqual(report.recorder.externalRequests, []);
  assert.equal(report.recorder.horizontalOverflow, 0);
  assert.equal(getModelGatewayCallCount(), calls, "no model call");
});
