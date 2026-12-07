/**
 * G-10 screens in a real browser (Chromium, 390, RTL): email signup with the phone typed twice,
 * then «نسيت كلمة المرور؟» → reset by code → sign in with the new password. Email delivery is an
 * in-memory sender (the codes are handed to the browser script); no network.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { db, markets, pool, users } from "@workspace/db";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.DINAR_EMAIL_SIGNUP = "true";
process.env.DINAR_PHONE_VERIFICATION_MODE = "DEFERRED_WITH_VERIFIED_EMAIL";
process.env.BDINAR_REQUIRE_PHONE_VERIFICATION = "1";
// No SMS provider: the deferred-phone launch mode (a staging-labelled deployment never uses the dev SMS code).
process.env.DINAR_DEPLOYMENT_ENV = "staging";

const { default: app } = await import("../src/app");
const { setEmailSenderForTests } = await import("../src/lib/auth");
const outbox: { to: string; text: string }[] = [];
setEmailSenderForTests(async (input) => { outbox.push(input); });
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const apiBase = `http://127.0.0.1:${(server.address() as any).port}`;
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));

test("G10-UI email signup and password reset in the browser", { timeout: 300_000 }, async () => {
  const web = await startDinarBrowserTestWeb(apiBase);
  const dir = `${process.cwd()}/.test-build`;
  const mailbox = `${dir}/g10-mailbox-${randomUUID()}.json`;
  const result = `${dir}/g10-result-${randomUUID()}.json`;
  const email = `g10ui-${randomUUID().slice(0, 8)}@example.test`;
  // A Jordanian mobile: the form's country defaults to Jordan when the device gives no hint.
  const phone = `79${String((Date.now() + process.pid) % 10_000_000).padStart(7, "0")}`;
  // The browser script polls this file for the latest code sent to the address.
  const timer = setInterval(() => void writeFile(mailbox, JSON.stringify(outbox)), 200);
  try {
    await promisify(execFile)(process.execPath, [process.cwd() + "/../dinar/test/email-auth-ui.mjs"], {
      cwd: process.cwd() + "/../dinar",
      env: { ...process.env, G10_WEB_BASE: web.baseUrl, G10_EMAIL: email, G10_PHONE: phone, G10_MAILBOX: mailbox, G10_RESULT: result },
      timeout: 240_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    const report = JSON.parse(await readFile(result, "utf8"));
    console.log("G10_BROWSER", JSON.stringify(report));
    assert.equal(report.failure, undefined, report.failure);
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.consoleErrors, []);
    assert.deepEqual(report.checks, ["signup-panel", "code-sent", "signed-in", "reset-panel", "reset-done", "signed-in-new-password"]);
    const [row] = await db.select().from(users).where(eq(users.email, email));
    assert.ok(row?.emailVerifiedAt, "the account holds the verified email");
    assert.equal(row?.phoneVerified, false);
  } finally {
    clearInterval(timer);
    await web.stop();
    await unlink(mailbox).catch(() => undefined);
    await unlink(result).catch(() => undefined);
  }
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});
