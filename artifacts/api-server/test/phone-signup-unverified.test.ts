/** Sign-up with a name, a phone and a password, without a code (DINAR_PHONE_SIGNUP_UNVERIFIED), as production runs. */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db, markets, pool } from "@workspace/db";
import { signupAddress } from "../src/lib/auth-rate-limiter";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_REQUIRE_PHONE_VERIFICATION = "1";
process.env.DINAR_PHONE_VERIFICATION_MODE = "DEFERRED_WITH_VERIFIED_EMAIL";
delete process.env.DINAR_PHONE_SIGNUP_UNVERIFIED;
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as any).port}`;
after(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); await pool.end(); });

const run = Date.now() % 100_000;
const phones = (index: number) => `79${String((run * 50 + index) % 10_000_000).padStart(7, "0")}`;
const net = `198.${(run % 50) + 50}.${Math.floor(run / 50) % 250}`;
async function call(path: string, body: unknown, ip: string, cookie = "") {
  const response = await fetch(`${origin}/api${path}`, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", origin, "X-Forwarded-For": ip, cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, data: (await response.json().catch(() => ({}))) as any, cookie: response.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ") };
}
const PASSWORD = "correct horse battery";
const signUp = (phoneNumber: string, ip: string) =>
  call("/auth/register", { displayName: "بلا رمز (اختبار)", phoneCountryCode: "+962", phoneNumber, accountCountry: "JO", password: PASSWORD, confirmPassword: PASSWORD, acceptTerms: true }, ip);
const signIn = (phoneNumber: string, password: string, ip: string) => call("/auth/login", { phoneCountryCode: "+962", phoneNumber, password }, ip);

test("PS-1 off: a code is still asked", async () => {
  assert.equal((await signUp(phones(0), `${net}.1`)).status, 400);
  assert.equal((await call("/auth/me", null, `${net}.1`)).data.phoneVerification, true);
});

test("PS-2 on: the account opens, signs in again, and its phone stays unverified", async () => {
  process.env.DINAR_PHONE_SIGNUP_UNVERIFIED = "true";
  const made = await signUp(phones(1), `${net}.2`);
  assert.equal(made.status, 201, JSON.stringify(made.data));
  assert.equal(made.data.user.phoneVerified, false);
  assert.equal((await call("/auth/me", null, `${net}.2`, made.cookie)).data.user.id, made.data.user.id, "the session holds");
  const me = (await call("/auth/me", null, `${net}.2`)).data;
  assert.deepEqual([me.phoneSignup, me.phoneVerification], [true, false]);
  assert.equal((await signIn(phones(1), PASSWORD, `${net}.3`)).status, 200);
  assert.equal((await signIn(phones(1), "a wrong password", `${net}.3`)).data.code, "WRONG_PASSWORD");
});

test("PS-3 one account per number, however it is written", async () => {
  for (const same of [phones(1), `0${phones(1)}`]) {
    const again = await signUp(same, `${net}.4`);
    assert.deepEqual([again.status, again.data.code], [409, "PHONE_ALREADY_REGISTERED"]);
  }
});

test("PS-4 an address opens ten accounts a day, another address is not affected", async () => {
  for (let index = 0; index < 10; index++) assert.equal((await signUp(phones(10 + index), `${net}.5`)).status, 201, String(index));
  const refused = await signUp(phones(30), `${net}.5`);
  assert.deepEqual([refused.status, refused.data.code], [429, "SIGNUP_ADDRESS_LIMIT"]);
  assert.equal((await signUp(phones(30), `${net}.6`)).status, 201);
  assert.equal(signupAddress("2001:db8:1:2:aaaa::1"), signupAddress("2001:db8:1:2:bbbb:1:2:3"));
  assert.notEqual(signupAddress("2001:db8:1:2::1"), signupAddress("2001:db8:1:3::1"));
});

test("PS-5 switched off again: the session ends and the code is asked", async () => {
  const made = await signUp(phones(31), `${net}.7`);
  delete process.env.DINAR_PHONE_SIGNUP_UNVERIFIED;
  assert.equal((await call("/auth/me", null, `${net}.7`, made.cookie)).data.user, null);
  assert.equal((await signIn(phones(31), PASSWORD, `${net}.7`)).data.code, "PHONE_NOT_VERIFIED");
});
