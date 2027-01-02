/**
 * CONNECT-01 browser journey: a real owner and business through the API, then Chromium on the
 * built app: registration on the page, then the business card in the conversation (mode, sections, import). No model, no payment.
 */
import "./local-object-storage";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, unlink } from "node:fs/promises";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { createServer } from "node:http";
import { eq } from "drizzle-orm";
import { businessProfiles, connectIntegrations, connectOffers, connectPartners, connectSites, db, offers, pool } from "@workspace/db";
import { connectImportListingId } from "../src/connect/catalog-import";
import { TEST_PNG } from "./listing-photo-fixture";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
async function call(path: string, cookie = "", body?: unknown) {
  const response = await fetch(`${origin}/api${path}`, { method: body === undefined ? "GET" : "POST", headers: { cookie, "content-type": "application/json", origin }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = text; }
  return { response, data, text };
}

await test("CONNECT-01 browser: three modes, persistence after reload, owner change, RTL at 320/390/1280", async () => {
  const password = `Connect-modes-${randomUUID().slice(0, 8)}!`;
  const registered = await call("/auth/register", "", { displayName: "تاجر أوضاع المتصفح", phoneCountryCode: "+962", phoneNumber: `79${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`, accountCountry: "JO", password, confirmPassword: password, acceptTerms: true });
  const reviewer = await call("/auth/register", "", { displayName: "مراجع", phoneCountryCode: "+962", phoneNumber: `79${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`, accountCountry: "JO", password, confirmPassword: password, acceptTerms: true });
  assert.equal(registered.response.status, 201, registered.text);
  const cookie = registered.response.headers.getSetCookie().find((value) => value.startsWith("bdinar_session="))!.split(";")[0]!;
  const business = await call("/business/profiles", cookie, { displayName: `متجر المتصفح ${randomUUID().replace(/[^a-f]/g, "").slice(0, 6)}`, categoryKey: "OTHER", idempotencyKey: randomUUID() });
  assert.equal(business.response.status, 201, business.text);
  // Review, site proof and the store read have their own suites; their outcome is set here directly.
  const offerId = randomUUID();
  const seed = createServer((_req, res) => void (async () => {
    const now = new Date();
    const businessId = business.data.business.id as string;
    const [partner] = await db.select().from(connectPartners).where(eq(connectPartners.businessId, businessId));
    await db.update(businessProfiles).set({ verificationStatus: "VERIFIED", verifiedAt: now, verifiedBy: reviewer.data.user.id }).where(eq(businessProfiles.id, businessId));
    await db.update(connectPartners).set({ status: "APPROVED" }).where(eq(connectPartners.id, partner!.id));
    const siteId = randomUUID(), integrationId = randomUUID();
    await db.insert(connectSites).values({ id: siteId, partnerId: partner!.id, hostname: `shop-${randomUUID().slice(0, 6)}.example`, status: "VERIFIED", challengeDigest: "0".repeat(64), challengeExpiresAt: now, verifiedAt: now, validUntil: new Date(now.getTime() + 30 * 86_400_000) });
    await db.insert(connectIntegrations).values({ id: integrationId, partnerId: partner!.id, siteId, name: "كتالوج", kind: "FEED", status: "APPROVED", mode: "SIMULATION_ONLY", capabilities: ["CATALOG_READ"] });
    await db.insert(connectOffers).values({ id: offerId, partnerId: partner!.id, integrationId, externalId: "ext-1", kind: "PRODUCT", title: "سماعة لاسلكية من المتجر", description: "سماعة لاسلكية أصلية بعلبتها من متجري الإلكتروني", categoryId: "electronics", priceMinor: 25_500, currencyCode: "JOD", minorUnitScale: 3, availability: "AVAILABLE", targetPath: "/p/1", sourceVersion: 1, sourceCheckedAt: now, payloadDigest: "f".repeat(64) });
    res.writeHead(204).end();
  })().catch((error) => { console.error(error); res.writeHead(500).end(); }));
  await new Promise<void>((resolve) => seed.listen(0, "127.0.0.1", resolve));
  const web = await startDinarBrowserTestWeb(origin);
  const resultPath = `/tmp/dinar-connect-modes-${randomUUID()}.json`;
  let browserError: unknown;
  try {
    await promisify(execFile)(process.execPath, [`${process.cwd()}/../dinar/test/connect-modes-ui.mjs`], {
      cwd: `${process.cwd()}/../dinar`,
      env: { ...process.env, CM_WEB_BASE: web.baseUrl, CM_API_ORIGIN: origin, CM_COOKIE: cookie, CM_RESULT_PATH: resultPath, CM_SEED_URL: `http://127.0.0.1:${(seed.address() as { port: number }).port}/`, CM_PHOTO: Buffer.from(TEST_PNG).toString("base64"), CM_SHOT: "/tmp/dinar-connect-modes-import.png" },
      timeout: 600_000,
      maxBuffer: 20 * 1024 * 1024,
    });
  } catch (error) {
    browserError = error;
  } finally {
    await web.stop();
    seed.close();
  }
  let report: any;
  try {
    report = JSON.parse(await readFile(resultPath, "utf8"));
    await unlink(resultPath);
  } catch {
    report = undefined;
  }
  console.log("CONNECT_MODES_BROWSER", JSON.stringify(report));
  if (browserError && !report) throw browserError;
  assert.equal(report.failure, undefined, report.failure);
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.consoleErrors, []);
  assert.deepEqual(report.externalRequests, []);
  assert.equal(report.horizontalOverflow, 0);
  // The browser's choices are what the database holds.
  const stored = await pool.query("select id, participation_mode from connect_partners where business_id=$1", [business.data.business.id]);
  assert.equal(stored.rows[0]?.participation_mode, "HYBRID");
  const [listing] = await db.select().from(offers).where(eq(offers.id, connectImportListingId(stored.rows[0]!.id, offerId)));
  assert.deepEqual([listing?.unitPriceMinor, listing?.availableQuantity, listing?.status], [25_500, 4, "PUBLISHED"], "one listing at the store's price with the owner's stock");
});

after(async () => {
  server.close();
  await pool.end();
});
