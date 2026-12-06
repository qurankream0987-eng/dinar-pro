/**
 * G-10: email signup without a prior session, and password reset by email code.
 * Resend is replaced by an in-memory sender; outbound requests are recorded and must be zero.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, pool, users } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
// Production-equivalent rule: a new account normally needs SMS-verified phone ownership.
process.env.BDINAR_REQUIRE_PHONE_VERIFICATION = "1";
const external: string[] = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = ((input: any, init?: any) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (!["127.0.0.1", "localhost"].includes(url.hostname)) external.push(url.hostname);
  return originalFetch(input, init);
}) as typeof fetch;

const { default: app } = await import("../src/app");
const { setEmailSenderForTests } = await import("../src/lib/auth");
const outbox: { to: string; subject: string; text: string }[] = [];
setEmailSenderForTests(async (input) => { outbox.push(input); });
const lastCode = (to: string) => [...outbox].reverse().find((m) => m.to === to)?.text.match(/\b(\d{6})\b/)?.[1];
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = 0;
type Jar = Map<string, string>;
async function request(path: string, body?: unknown, jar: Jar = new Map(), method = "POST") {
  const response = await fetch(base + path, {
    method,
    headers: {
      "content-type": "application/json",
      origin: base.replace("/api", ""),
      "X-Forwarded-For": `198.43.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}`,
      ...(jar.size ? { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } : {}),
    },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  for (const cookie of response.headers.getSetCookie()) {
    const [pair] = cookie.split(";");
    const [name, ...value] = pair!.split("=");
    if (/Expires=Thu, 01 Jan 1970/i.test(cookie) || value.join("=") === "") jar.delete(name!);
    else jar.set(name!, value.join("="));
  }
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, jar };
}

const phoneBase = 51_600_000 + ((Date.now() + process.pid + 71) % 150_000);
let phoneOffset = 0;
const nextPhone = () => String(phoneBase + 3 * phoneOffset++);
const nextEmail = () => `g10-${randomUUID().slice(0, 8)}@example.test`;
const on = () => { process.env.DINAR_EMAIL_SIGNUP = "true"; process.env.DINAR_PHONE_VERIFICATION_MODE = "DEFERRED_WITH_VERIFIED_EMAIL"; };
const off = () => { delete process.env.DINAR_EMAIL_SIGNUP; delete process.env.DINAR_PHONE_VERIFICATION_MODE; };
const PASSWORD = "correct horse battery";
const signupBody = (phoneNumber: string, extra: Record<string, unknown> = {}) => ({
  displayName: "مستخدم البريد", phoneCountryCode: "+965", phoneNumber, accountCountry: "KW",
  password: PASSWORD, confirmPassword: PASSWORD, acceptTerms: true, ...extra,
});
const who = async (jar: Jar) => (await request("/auth/me", undefined, jar, "GET")).data?.user ?? null;
async function verifiedEmail(email: string, jar: Jar = new Map()) {
  const challenge = await request("/auth/email/challenge", { email }, jar);
  assert.equal(challenge.status, 202, challenge.raw);
  const verified = await request("/auth/email/verify", { email, code: lastCode(email) }, jar);
  assert.equal(verified.status, 200, verified.raw);
  return verified.data.emailVerificationToken as string;
}
async function signUp(email: string, phoneNumber = nextPhone()) {
  const jar: Jar = new Map();
  const emailVerificationToken = await verifiedEmail(email, jar);
  const created = await request("/auth/register", signupBody(phoneNumber, { emailVerificationToken, phoneNumberConfirm: phoneNumber }), jar);
  return { created, jar, phoneNumber };
}

await test("G10-1 flag OFF: every new route is 404 and register keeps today's phone rule", async () => {
  off();
  for (const path of ["/auth/email/challenge", "/auth/email/verify", "/auth/password/reset-request", "/auth/password/reset"])
    assert.equal((await request(path, { email: nextEmail() })).status, 404, path);
  const phoneNumber = nextPhone();
  const refused = await request("/auth/register", signupBody(phoneNumber, { emailVerificationToken: "x.y", phoneNumberConfirm: phoneNumber }));
  assert.equal(refused.status, 400, "no SMS token and no email path when off");
  assert.equal(outbox.length, 0);
});

await test("G10-2 verified email + phone typed twice → account and session; email stored as verified, phone not", async () => {
  on();
  const email = nextEmail();
  const { created, jar, phoneNumber } = await signUp(email);
  assert.equal(created.status, 201, created.raw);
  assert.ok(await who(jar), "signed in");
  const [row] = await db.select().from(users).where(eq(users.email, email));
  assert.ok(row?.emailVerifiedAt);
  assert.equal(row?.phoneVerified, false);
  assert.ok(row?.normalizedPhone.endsWith(phoneNumber));
  // The verify cookie is gone and the ticket text never reached the response body before verify.
  assert.equal(jar.has("bdinar_email_signup"), false);
});

await test("G10-3 no code → 400; wrong code → 400; mismatched phone confirmation → 400; forged ticket → 400", async () => {
  on();
  const phoneNumber = nextPhone();
  assert.equal((await request("/auth/register", signupBody(phoneNumber))).status, 400, "no token and no SMS");
  const email = nextEmail();
  const jar: Jar = new Map();
  await request("/auth/email/challenge", { email }, jar);
  const good = lastCode(email)!;
  const wrong = String((Number(good) + 1) % 1_000_000).padStart(6, "0");
  assert.equal((await request("/auth/email/verify", { email, code: wrong }, jar)).status, 400);
  assert.equal((await request("/auth/email/verify", { email: nextEmail(), code: good }, jar)).status, 400, "code bound to its email");
  assert.equal((await request("/auth/email/verify", { email, code: good })).status, 400, "code needs the requesting browser's ticket");
  const token = (await request("/auth/email/verify", { email, code: good }, jar)).data.emailVerificationToken as string;
  assert.equal((await request("/auth/register", signupBody(phoneNumber, { emailVerificationToken: token, phoneNumberConfirm: nextPhone() }))).status, 400);
  const [payload] = token.split(".");
  assert.equal((await request("/auth/register", signupBody(phoneNumber, { emailVerificationToken: `${payload}.AAAA`, phoneNumberConfirm: phoneNumber }))).status, 400);
});

await test("G10-4 expired tickets are refused", async () => {
  const { issueEmailTicket, readEmailTicket } = await import("../src/lib/email-auth-tickets");
  const t = issueEmailTicket({ purpose: "signup-code", email: "a@example.test", code: "123456", ttlMs: 1000, now: Date.now() - 5000 });
  assert.equal(readEmailTicket(t, "signup-code", { email: "a@example.test", code: "123456" }), null);
  const fresh = issueEmailTicket({ purpose: "signup-code", email: "a@example.test", code: "123456", ttlMs: 60_000 });
  assert.ok(readEmailTicket(fresh, "signup-code", { email: "a@example.test", code: "123456" }));
  assert.equal(readEmailTicket(fresh, "reset-code", { email: "a@example.test", code: "123456" }), null, "purpose-bound");
});

await test("G10-5 enumeration-safe: same status and body for a new and an existing email", async () => {
  on();
  const existing = nextEmail();
  assert.equal((await signUp(existing)).created.status, 201);
  const a = await request("/auth/email/challenge", { email: existing });
  const b = await request("/auth/email/challenge", { email: nextEmail() });
  assert.equal(a.status, b.status);
  assert.deepEqual(a.data, b.data);
  assert.match(outbox.at(-2)!.subject, /محاولة تسجيل/u, "existing owner gets a notice, not a code");
  const r1 = await request("/auth/password/reset-request", { email: existing });
  const r2 = await request("/auth/password/reset-request", { email: nextEmail() });
  assert.equal(r1.status, r2.status);
  assert.deepEqual(r1.data, r2.data);
  // a taken email never yields a signup code: the notice carries none, so verification fails
  // and a still-valid earlier ticket for a taken email ends in the generic 409, not a second account
  const email = nextEmail();
  const token = await verifiedEmail(email);
  const p1 = nextPhone();
  assert.equal((await request("/auth/register", signupBody(p1, { emailVerificationToken: token, phoneNumberConfirm: p1 }))).status, 201);
  const p2 = nextPhone();
  const dup = await request("/auth/register", signupBody(p2, { emailVerificationToken: token, phoneNumberConfirm: p2 }));
  assert.equal(dup.status, 409, dup.raw);
});

await test("G10-6 reset sets the password, revokes every session, single-use; login and logout work", async () => {
  on();
  const email = nextEmail();
  const { jar: first, phoneNumber } = await signUp(email);
  const login = await request("/auth/login", { phoneCountryCode: "+965", phoneNumber, password: PASSWORD });
  assert.equal(login.status, 200, login.raw);
  const second = login.jar;
  const resetJar: Jar = new Map();
  assert.equal((await request("/auth/password/reset-request", { email }, resetJar)).status, 202);
  const code = lastCode(email)!;
  const NEW = "a brand new passphrase";
  assert.equal((await request("/auth/password/reset", { email, code, password: NEW, confirmPassword: NEW + "x" }, resetJar)).status, 400);
  const savedTicket = resetJar.get("bdinar_email_reset")!;
  const reset = await request("/auth/password/reset", { email, code, password: NEW, confirmPassword: NEW }, resetJar);
  assert.equal(reset.status, 200, reset.raw);
  assert.equal(await who(first), null, "old session 1 revoked");
  assert.equal(await who(second), null, "old session 2 revoked");
  assert.equal((await request("/auth/login", { phoneCountryCode: "+965", phoneNumber, password: PASSWORD })).status, 401);
  const relog = await request("/auth/login", { phoneCountryCode: "+965", phoneNumber, password: NEW });
  assert.equal(relog.status, 200, relog.raw);
  assert.equal((await request("/auth/logout", {}, relog.jar)).status < 300, true);
  assert.equal(await who(relog.jar), null);
  // replaying the same, still-unexpired ticket after the change fails (fingerprint moved)
  assert.ok(savedTicket);
  resetJar.set("bdinar_email_reset", savedTicket);
  const replay = await request("/auth/password/reset", { email, code, password: "yet another passphrase", confirmPassword: "yet another passphrase" }, resetJar);
  assert.equal(replay.status, 400);
});

await test("G10-7 code attempts per email are rate-limited", async () => {
  on();
  const email = nextEmail();
  const jar: Jar = new Map();
  await request("/auth/email/challenge", { email }, jar);
  const statuses: number[] = [];
  for (let i = 0; i < 7; i++) statuses.push((await request("/auth/email/verify", { email, code: "000000" }, jar)).status);
  assert.ok(statuses.includes(429), String(statuses));
});

await test("G10-8 deferred mode unset: email path is ignored at register; challenge refuses", async () => {
  process.env.DINAR_EMAIL_SIGNUP = "true";
  delete process.env.DINAR_PHONE_VERIFICATION_MODE;
  assert.equal((await request("/auth/email/challenge", { email: nextEmail() })).status, 400);
  const phoneNumber = nextPhone();
  assert.equal((await request("/auth/register", signupBody(phoneNumber, { emailVerificationToken: "a.b", phoneNumberConfirm: phoneNumber }))).status, 400);
  off();
});

await test("no outbound network", () => assert.deepEqual(external, []));
await test("teardown", async () => { server.close(); await pool.end(); });
