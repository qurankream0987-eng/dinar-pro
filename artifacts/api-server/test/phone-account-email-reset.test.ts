/** A phone account adds its email and gets a forgotten password back, as production runs. The provider is replaced: no email leaves. */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, markets, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
Object.assign(process.env, {
  BDINAR_REQUIRE_PHONE_VERIFICATION: "1", DINAR_PHONE_VERIFICATION_MODE: "DEFERRED_WITH_VERIFIED_EMAIL", DINAR_PHONE_SIGNUP_UNVERIFIED: "true",
  DINAR_EMAIL_SIGNUP: "true", RESEND_API_KEY: "re_test_only", RESEND_FROM_EMAIL: "no-reply@example.test",
});
delete process.env.DINAR_EMAIL_PRODUCTION;
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as any).port}`;
const network = globalThis.fetch;
const sent: { to: string; text: string }[] = [];
globalThis.fetch = (async (input: any, init?: any) => {
  const url = String(input?.url ?? input);
  if (!url.includes("resend")) return network(input, init);
  const body = JSON.parse(init.body);
  sent.push({ to: [body.to].flat()[0], text: body.text });
  return new Response(JSON.stringify({ id: randomUUID() }), { status: 200 });
}) as typeof fetch;
const environment = process.env.DINAR_DEPLOYMENT_ENV;
const asProduction = async <T>(work: () => Promise<T>) => {
  process.env.DINAR_DEPLOYMENT_ENV = "production";
  try { return await work(); } finally { if (environment === undefined) delete process.env.DINAR_DEPLOYMENT_ENV; else process.env.DINAR_DEPLOYMENT_ENV = environment; }
};
after(async () => { globalThis.fetch = network; await new Promise<void>((resolve) => server.close(() => resolve())); await pool.end(); });

const run = Date.now() % 10_000_000;
const phone = { phoneCountryCode: "+962", phoneNumber: `78${String(run).padStart(7, "0")}` };
const ip = `198.19.${run % 250}.${Math.floor(run / 250) % 250}`;
const call = (path: string, body: unknown, cookie = "") => asProduction(async () => {
  const response = await network(`${origin}/api${path}`, { method: body ? "POST" : "GET", headers: { "content-type": "application/json", origin, "X-Forwarded-For": ip, cookie }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: response.status, data: (await response.json().catch(() => ({}))) as any, cookie: response.headers.getSetCookie().map((line) => line.split(";")[0]).join("; ") };
});
const OLD = "correct horse battery", NEW = "another long passphrase";
const email = `reset-${randomUUID().slice(0, 8)}@example.test`;
const code = () => sent.at(-1)!.text.match(/\d{6}/)![0];
let cookie = "";

test("PE-1 switched off, production sends nothing even with the key in place", async () => {
  const made = await call("/auth/register", { displayName: "بريد (اختبار)", ...phone, accountCountry: "JO", password: OLD, confirmPassword: OLD, acceptTerms: true });
  assert.equal(made.status, 201, JSON.stringify(made.data));
  cookie = made.cookie;
  assert.equal((await call("/account/email/verification", { email }, cookie)).status, 403);
  assert.equal(sent.length, 0);
});

test("PE-2 switched on: the email is confirmed, the code sets a new password, the old one and the old session stop", async () => {
  process.env.DINAR_EMAIL_PRODUCTION = "true";
  assert.equal((await call("/auth/me", null)).data.passwordReset, true);
  await call("/auth/password/reset-request", { email });
  assert.equal(sent.length, 0, "an address nobody confirmed gets no code");
  const asked = await call("/account/email/verification", { email }, cookie);
  assert.equal(asked.status, 202, JSON.stringify(asked.data));
  assert.equal(sent.at(-1)!.to, email);
  assert.equal((await call("/account/email/verification/confirm", { challengeId: asked.data.challengeId, code: code() }, cookie)).status, 200);

  const reset = await call("/auth/password/reset-request", { email });
  assert.deepEqual([reset.status, sent.length], [202, 2]);
  assert.equal((await call("/auth/password/reset", { email, code: code(), password: NEW, confirmPassword: NEW }, reset.cookie)).status, 200);
  assert.equal((await call("/auth/login", { ...phone, password: OLD })).status, 401);
  assert.equal((await call("/auth/login", { ...phone, password: NEW })).status, 200);
  assert.ok(!(await call("/auth/me", null, cookie)).data.user, "the session from before the reset is closed");
});
