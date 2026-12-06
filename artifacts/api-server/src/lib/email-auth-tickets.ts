/**
 * G-10 — email signup and password recovery without SMS, with no new table.
 *
 * A code request sets an HMAC-signed, short-lived ticket cookie in the requesting browser; the code
 * itself goes only to the inbox. The ticket carries a digest of (email, code), never the code. A
 * reset ticket also binds a fingerprint of the account's current password hash, so it is void once
 * the password changes (single use) and never matches for an address with no account. Brute force
 * is bounded by the durable, database-backed auth rate limiter (per IP and per email).
 *
 * Gate: DINAR_EMAIL_SIGNUP=true (default OFF). Signup additionally needs the deferred-phone mode,
 * the Owner's SMS-free launch decision; email verification itself is never skipped.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const EMAIL_CODE_TTL_MS = 10 * 60 * 1000;
export const EMAIL_VERIFIED_TTL_MS = 30 * 60 * 1000;
export type EmailTicketPurpose = "signup-code" | "signup-verified" | "reset-code";

export const emailAuthEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_EMAIL_SIGNUP === "true";

function secret() {
  const value = process.env.SESSION_SECRET;
  if (!value || value.length < 32) throw new Error("Session signing key is unavailable");
  return value;
}

export function normalizeEmail(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 320) return undefined;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/u.test(email) ? email : undefined;
}

const mac = (purpose: string, payload: string) => createHmac("sha256", secret()).update(`email-auth\0${purpose}\0${payload}`).digest("base64url");
const codeDigest = (purpose: string, email: string, code: string) => createHmac("sha256", secret()).update(`email-auth-code\0${purpose}\0${email}\0${code}`).digest("base64url");
/** A fingerprint of the current password hash: changes whenever the password does. */
export const passwordFingerprint = (passwordHash: string) => createHmac("sha256", secret()).update(`email-auth-pw\0${passwordHash}`).digest("base64url").slice(0, 32);

export function issueEmailTicket(input: { purpose: EmailTicketPurpose; email: string; code?: string; fingerprint?: string; ttlMs: number; now?: number }): string {
  const body = {
    e: input.email,
    x: (input.now ?? Date.now()) + input.ttlMs,
    n: randomBytes(9).toString("base64url"),
    ...(input.code ? { d: codeDigest(input.purpose, input.email, input.code) } : {}),
    ...(input.fingerprint ? { f: input.fingerprint } : {}),
  };
  const payload = Buffer.from(JSON.stringify(body)).toString("base64url");
  return `${payload}.${mac(input.purpose, payload)}`;
}

export type EmailTicket = { email: string; fingerprint?: string };

/** Valid signature, purpose, not expired, same email and (when given) the right code. */
export function readEmailTicket(value: unknown, purpose: EmailTicketPurpose, expect: { email?: string; code?: string } = {}, now = Date.now()): EmailTicket | null {
  if (typeof value !== "string" || value.length > 2048) return null;
  const [payload, given, extra] = value.split(".");
  if (!payload || !given || extra !== undefined || !/^[A-Za-z0-9_-]+$/u.test(payload) || !/^[A-Za-z0-9_-]+$/u.test(given)) return null;
  const expected = Buffer.from(mac(purpose, payload), "base64url");
  const received = Buffer.from(given, "base64url");
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) return null;
  let data: { e?: unknown; x?: unknown; d?: unknown; f?: unknown };
  try { data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")); } catch { return null; }
  if (typeof data.e !== "string" || typeof data.x !== "number" || data.x <= now) return null;
  if (expect.email !== undefined && data.e !== expect.email) return null;
  if (expect.code !== undefined) {
    if (typeof data.d !== "string" || !/^\d{6}$/u.test(expect.code)) return null;
    const want = Buffer.from(codeDigest(purpose, data.e, expect.code));
    const have = Buffer.from(data.d);
    if (want.length !== have.length || !timingSafeEqual(want, have)) return null;
  }
  return { email: data.e, ...(typeof data.f === "string" ? { fingerprint: data.f } : {}) };
}

const escape = (value: string) => value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function renderAccountExistsEmail() {
  return {
    subject: "محاولة تسجيل ببريدك في جاسم",
    text: "طلب أحدهم إنشاء حساب في جاسم بهذا البريد، لكن لديك حسابًا بالفعل. سجّل الدخول، أو استعد كلمة المرور إن نسيتها. إذا لم تكن أنت، فتجاهل هذه الرسالة.",
    html: '<div lang="ar" dir="rtl"><p>طلب أحدهم إنشاء حساب في جاسم بهذا البريد، لكن لديك حسابًا بالفعل.</p><p>سجّل الدخول، أو استعد كلمة المرور إن نسيتها. إذا لم تكن أنت، فتجاهل هذه الرسالة.</p></div>',
  };
}

export function renderPasswordResetEmail(code: string) {
  return {
    subject: "رمز استعادة كلمة المرور في جاسم",
    text: `رمز استعادة كلمة المرور هو ${code}. ينتهي خلال عشر دقائق، وعند استخدامه تُغلق كل جلساتك المفتوحة. إذا لم تطلبه، فتجاهل هذه الرسالة؛ كلمة مرورك لم تتغير.`,
    html: `<div lang="ar" dir="rtl"><p>رمز استعادة كلمة المرور في جاسم:</p><p style="font-size:28px;font-weight:700;letter-spacing:6px">${escape(code)}</p><p>ينتهي خلال عشر دقائق، وعند استخدامه تُغلق كل جلساتك المفتوحة. إذا لم تطلبه، فتجاهل هذه الرسالة؛ كلمة مرورك لم تتغير.</p></div>`,
  };
}
