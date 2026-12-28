/**
 * The visitor's trial in a real browser (Chromium) at 320, 390 and 1366: buying result 3 opens sign-in and does so
 * again on a second press, no product is advertised twice, one strip at most, nothing covers a card's button,
 * and changing market is two taps that keep the conversation. Demo products only; nothing leaves the machine.
 */
import "./listing-photo-shim";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile, unlink } from "node:fs/promises";
import { promisify } from "node:util";
import { test } from "node:test";
import assert from "node:assert/strict";
import { eq, inArray } from "drizzle-orm";
import { db, markets, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
Object.assign(process.env, {
  BDINAR_BLOCK_MODEL_CALLS: "1", DINAR_SANDBOX_PAYMENTS: "true", DINAR_DEPLOYMENT_ENV: "staging", DINAR_WHOP_ENVIRONMENT: "sandbox",
  DINAR_CONNECT_ENABLED: "true", DINAR_DIRECT_ORDERS: "true", DINAR_JASSIM_ADS: "true", BDINAR_PROMOTIONS_ENABLED: "true",
});
delete process.env.BDINAR_COMMERCE_MODE;
const { default: app } = await import("../src/app");
const { addDemoMarket } = await import("../src/lib/demo-market");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
test.after(async () => { server.close(); await pool.end(); });

test("a visitor buys result 3, sees no repeated ad, and changes market without losing the conversation", async () => {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(inArray(markets.id, ["JO", "KW"]));
  await db.update(markets).set({ isActive: false, status: "DISABLED" }).where(eq(markets.id, "IQ"));
  await addDemoMarket();
  const phoneNumber = `79${String(Date.now() % 10_000_000).padStart(7, "0")}`;
  const made = await fetch(`${origin}/api/auth/register`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ displayName: "زائر صار مشتريًا", phoneCountryCode: "+962", phoneNumber, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true, city: "عمان", area: "خلدا" }) });
  assert.equal(made.status, 201, await made.clone().text());
  const account = made.headers.getSetCookie().find((value) => value.startsWith("bdinar_session="))!.split(";")[0]!;
  const web = await startDinarBrowserTestWeb(origin);
  const reportPath = `/tmp/dinar-visitor-${randomUUID()}.json`;
  let runError: unknown;
  try {
    await promisify(execFile)(process.execPath, [`${process.cwd()}/../dinar/test/visitor-findings-ui.mjs`], {
      cwd: `${process.cwd()}/../dinar`,
      env: { ...process.env, VF_WEB: web.baseUrl, VF_API: origin, VF_ACCOUNT: account, VF_REPORT: reportPath, VF_SHOTS: `${process.env.DINAR_BROWSER_EVIDENCE_DIR ?? `${process.cwd()}/.test-build/browser-evidence`}/visitor-findings` },
      timeout: 600_000, maxBuffer: 20 * 1024 * 1024,
    });
  } catch (error) { runError = error; } finally { await web.stop(); }
  let report: any;
  try { report = JSON.parse(await readFile(reportPath, "utf8")); await unlink(reportPath); } catch { /* reported below */ }
  if (!report) throw runError ?? new Error("no browser report");
  console.log("VISITOR_BROWSER", JSON.stringify(report));
  assert.equal(report.failure, undefined, report.failure);
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.externalRequests, []);
  assert.ok(report.checks.length >= 22, JSON.stringify(report.checks));
});
