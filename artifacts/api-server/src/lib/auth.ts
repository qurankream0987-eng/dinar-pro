import { isTrialPerson, trialLinkPerson } from "./trial-accounts";
import { sandboxPaymentsEnabled } from "./sandbox-payments";
import { myPlaceEnabled } from "../ai/my-place-instruction";
import { clearGuestId } from "./guest-policy";
import {
  randomBytes,
  randomUUID,
  scrypt as scryptCallback,
  timingSafeEqual,
  createHash,
} from "node:crypto";

import { Router, type RequestHandler } from "express";
import {
  db,
  accountIdentities,
  users,
  sessions,
  markets,
  policyAcceptances,
  policyConsentEvents,
  phoneVerificationChallenges,
} from "@workspace/db";
import {
  LoginAccountBody,
  RegisterAccountBody,
  RequestPhoneVerificationChallengeBody,
  RequestPhoneVerificationChallengeResponse,
  VerifyPhoneVerificationChallengeBody,
  VerifyPhoneVerificationChallengeResponse,
} from "@workspace/api-zod";
import { canHoldSession, SESSION_STATUSES } from "./account-status";
import { grantPremiumTrialAtSignup } from "./ai-premium-trial";
import { signupConsentRows } from "./policy-lifecycle";
import { and, eq, gt, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import { parsePhoneNumberFromString } from "libphonenumber-js/max";
import { providerDeploymentEnvironment } from "./market-capability-registry";
import { z } from "zod";
import {
  GOOGLE_PENDING_COOKIE,
  GOOGLE_PROVIDER,
  PENDING_TICKET_TTL_MS,
  googleClientId,
  issuePendingTicket,
  readPendingTicket,
  verifyGoogleIdToken,
} from "./google-identity";
import { countries, countryByCode } from "@workspace/global";
import {
  publicMarkets,
  GUEST_MARKET_COOKIE,
  isMarketAvailable,
  marketFor,
  resolveMarket,
  guestDefaultMarket,
} from "./markets";
import {
  invalidateSellerEmployeeSessionsForActor,
  invalidateSellerEmployeeSessionsForActorTx,
} from "./business-delegations";
import { DEFAULT_MARKET } from "@workspace/global";
import {
  AUTH_RATE_LIMIT_SCOPE,
  createAuthRateLimitMiddleware,
  consumeRateLimit,
  signupAddress,
} from "./auth-rate-limiter";
import { newEmailVerificationCode, sendResendEmail } from "./resend-email";
import { renderVerificationEmail } from "./resend-notifications";
import { catalogImportEnabled, sheetImportEnabled, sheetPhotosEnabled } from "./catalog-import/flag";
import { withTestPayer } from "./test-payments";
import { withPriceViewer } from "./trader-prices";
import { pdfReadEnabled } from "./pdf-read/flag";
import { commerceMode, directOrdersEnabled } from "./commerce-mode";
import { birdOnRequestEnabled } from "./ads/jassim-bird";
import {
  EMAIL_CODE_TTL_MS,
  EMAIL_VERIFIED_TTL_MS,
  emailAuthEnabled,
  issueEmailTicket,
  normalizeEmail,
  passwordFingerprint,
  readEmailTicket,
  renderAccountExistsEmail,
  renderPasswordResetEmail,
} from "./email-auth-tickets";
import {
  getPhoneVerificationProvider,
  matchesPhoneVerificationCode,
  newPhoneVerificationCode,
  newRegistrationVerificationToken,
  phoneVerificationDigest,
  PHONE_VERIFICATION_CODE_TTL_MS,
  PHONE_VERIFICATION_MAX_ATTEMPTS,
} from "./phone-verification";
import { acceptancePhoneVerificationOff } from "./acceptance-phone-verification";
const scrypt = (password: string, salt: string, length: number, options: any) =>
  new Promise<Buffer>((resolve, reject) =>
    scryptCallback(password, salt, length, options, (error, key) =>
      error ? reject(error) : resolve(key),
    ),
  );
const phoneVerificationRequired = () =>
  (process.env.NODE_ENV !== "development" ||
    process.env.BDINAR_REQUIRE_PHONE_VERIFICATION === "1") &&
  !acceptancePhoneVerificationOff();
/**
 * Owner decision 2026-11-26 (no SMS provider at launch): DINAR_PHONE_VERIFICATION_MODE=
 * DEFERRED_WITH_VERIFIED_EMAIL lets an account hold a session when its EMAIL is verified (by Google)
 * even though its phone is not. The phone is still required (typed twice) as an unverified contact
 * number: it is never used to link or take over another account, and unverified buyers have a
 * limit on open cash orders. Any other value keeps phone ownership mandatory.
 */
export const phoneVerificationDeferred = () =>
  process.env.DINAR_PHONE_VERIFICATION_MODE === "DEFERRED_WITH_VERIFIED_EMAIL";
/**
 * Owner decision 2027-01-02 («اجعل التسجيل برقم الهاتف والاسم وكلمة السر متاحًا ولكن من غير تحقق»):
 * DINAR_PHONE_SIGNUP_UNVERIFIED=true (off by default) opens sign-up and sign-in with a name, a phone and a password,
 * without a code. The phone stays unverified and never links to another account; Google stays as it is. An address
 * may open SIGNUPS_PER_ADDRESS_A_DAY such accounts. Switched off again, those accounts cannot sign in until verified.
 */
export const phoneSignupUnverified = () => process.env.DINAR_PHONE_SIGNUP_UNVERIFIED?.trim().toLowerCase() === "true";
export const SIGNUPS_PER_ADDRESS_A_DAY = 10;
/** Whether the phone forms ask for a code. */
const phoneCodeAsked = () => phoneVerificationRequired() && !phoneSignupUnverified();
export function canIssueSession(user: { phoneVerified: boolean; emailVerifiedAt: Date | null }): boolean {
  if (!phoneCodeAsked() || user.phoneVerified) return true;
  return phoneVerificationDeferred() && user.emailVerifiedAt !== null;
}
export const digest = (value: string) =>
  createHash("sha256").update(value).digest("hex");
export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  const key = (await scrypt(password, salt, 64, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 67108864,
  })) as Buffer;
  return `scrypt:${salt}:${key.toString("hex")}`;
}
export async function verifyPassword(password: string, stored: string) {
  const [, salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  const key = (await scrypt(password, salt, 64, {
    N: 32768,
    r: 8,
    p: 1,
    maxmem: 67108864,
  })) as Buffer;
  const expected = Buffer.from(hash, "hex");
  return key.length === expected.length && timingSafeEqual(key, expected);
}
export function normalizePhone(prefix: unknown, number: unknown) {
  if (typeof prefix !== "string" || typeof number !== "string" || number.length > 100) throw new Error("PHONE");
  const convert = (s: string) => s.replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632)).replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).replace(/[\s()-]/g,"");
  const code = convert(prefix).replace(/^\+/, "");
  let local = convert(number).replace(/^00/, "+");
  if (!/^\d{1,3}$/.test(code)) throw new Error("PHONE");
  const parsed = parsePhoneNumberFromString(local.startsWith("+") ? local : `+${code}${local}`, { extract: false });
  if (!parsed || !parsed.isValid() || parsed.ext || parsed.countryCallingCode !== code) throw new Error("PHONE");
  return { normalizedPhone: parsed.number, phoneNumber: parsed.nationalNumber, phoneCountryCode: `+${parsed.countryCallingCode}` };
}
export const safeUser = (u: typeof users.$inferSelect) => {
  const { passwordHash, email: _email, emailVerifiedAt: _emailVerifiedAt, ...safe } = u;
  return safe;
};
declare global {
  namespace Express {
    interface Request {
      actor?: typeof users.$inferSelect;
      sessionHash?: string;
    }
  }
}
export const sessionMiddleware: RequestHandler = async (req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  const token = req.cookies?.bdinar_session;
  if (typeof token === "string" && /^[a-f0-9]{64}$/.test(token)) {
    const rows = await db
      .select({ user: users })
      .from(sessions)
      .innerJoin(users, eq(sessions.userId, users.id))
      .where(
        and(
          eq(sessions.id, digest(token)),
          gt(sessions.expiresAt, new Date()),
          inArray(users.status, [...SESSION_STATUSES]),
          !phoneCodeAsked()
            ? undefined
            : phoneVerificationDeferred()
              ? or(eq(users.phoneVerified, true), isNotNull(users.emailVerifiedAt))
              : eq(users.phoneVerified, true),
        ),
      );
    if (rows[0]) {
      req.actor = rows[0].user;
      req.sessionHash = digest(token);
    }
  }
  await withPriceViewer(req.actor?.id, () => withTestPayer(req.actor, next));
};
export const requireAuth: RequestHandler = (req, res, next) => {
  if (!req.actor) {
    res.status(401).json({ error: "سجّل الدخول للمتابعة" });
    return;
  }
  next();
};
const registrationLimit = createAuthRateLimitMiddleware((req) => {
  try {
    const phone = normalizePhone(
      req.body?.phoneCountryCode,
      req.body?.phoneNumber,
    );
    return {
      scope: AUTH_RATE_LIMIT_SCOPE.registrationPhone,
      value: phone.normalizedPhone,
    };
  } catch {
    return undefined;
  }
});
const loginLimit = createAuthRateLimitMiddleware((req) => {
  try {
    const phone = normalizePhone(
      req.body?.phoneCountryCode,
      req.body?.phoneNumber,
    );
    return {
      scope: AUTH_RATE_LIMIT_SCOPE.loginPhone,
      value: phone.normalizedPhone,
    };
  } catch {
    return undefined;
  }
});
const passwordChangeLimit = createAuthRateLimitMiddleware((req) =>
  req.actor
    ? {
        scope: AUTH_RATE_LIMIT_SCOPE.passwordUser,
        value: req.actor.id,
      }
    : undefined,
);
const router = Router();
const cookieOptions = {
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
};
async function startSession(
  res: any,
  user: typeof users.$inferSelect,
  guestMarketId?: unknown,
) {
  let sessionUser = user;
  if (
    typeof guestMarketId === "string" &&
    guestMarketId.length <= 32 &&
    guestMarketId !== user.activeMarketId
  ) {
    const [selectedMarket] = await db
      .select()
      .from(markets)
      .where(eq(markets.id, guestMarketId));
    if (
      selectedMarket &&
      isMarketAvailable(await resolveMarket(selectedMarket))
    ) {
      const [updatedUser] = await db
        .update(users)
        .set({ activeMarketId: selectedMarket.id, updatedAt: new Date() })
        .where(eq(users.id, user.id))
        .returning();
      if (updatedUser) sessionUser = updatedUser;
    }
  }
  if (!canIssueSession(user))
    throw new Error("Cannot issue a session before phone ownership (or, in deferred mode, the email) is verified");
  const token = randomBytes(32).toString("hex");
  await db.insert(sessions).values({
    id: digest(token),
    userId: sessionUser.id,
    expiresAt: new Date(Date.now() + 7 * 86400000),
  });
  res.cookie("bdinar_session", token, {
    ...cookieOptions,
    maxAge: 7 * 86400000,
  });
  res.clearCookie(GUEST_MARKET_COOKIE, cookieOptions);
  // Guest policy v2: the account starts its own allowance; a later guest visit gets a new guest id.
  clearGuestId(res);
  return safeUser(sessionUser);
}
router.get("/auth/me", async (req, res): Promise<void> => {
  const market = await marketFor(req);
  const cookieMarketId = req.cookies?.[GUEST_MARKET_COOKIE];
  res.json({
    user: req.actor ? safeUser(req.actor) : null,
    marketId: market.id,
    // A guest's market is «chosen» only when they picked it (the guest market cookie names the
    // market in use); otherwise it is the default shown to every new visitor. A display fact for
    // moving a guest conversation into an account; it grants nothing.
    ...(req.actor ? {} : { marketChosen: typeof cookieMarketId === "string" && cookieMarketId === market.id, guestDefaultMarketId: guestDefaultMarket() }),
    // Whether a new account can be created with a phone number (SMS available, or development).
    // False in deferred mode: new accounts are created with Google instead.
    phoneSignup: !phoneCodeAsked() || getPhoneVerificationProvider() !== undefined,
    // Whether sign-up and sign-in ask for a phone code (false in development, or in Acceptance
    // with DINAR_ACCEPTANCE_PHONE_VERIFICATION_OFF). It grants nothing; the server decides.
    phoneVerification: phoneCodeAsked(),
    // G-13: whether the client may offer PDF catalog upload (DINAR_CATALOG_IMPORT, off by default).
    catalogImport: catalogImportEnabled(),
    sheetImport: sheetImportEnabled(),
    sheetPhotos: sheetPhotosEnabled(),
    // «جاسم يقرأ PDF»: whether the composer offers PDF files to read and ask about (DINAR_PDF_READ).
    pdfRead: pdfReadEnabled(),
    // G-16: CONTACT_FIRST (1.0 default) hides order-only entries such as «طلباتي».
    commerceMode: commerceMode(),
    // Whether «شراء» opens an order card paid directly to the seller (DINAR_DIRECT_ORDERS).
    directOrders: directOrdersEnabled(),
    // Whether the page offers the ways to call Jassim Bird (DINAR_BIRD_ON_REQUEST, off by default).
    birdOnRequest: birdOnRequestEnabled(),
    // Whether the page may offer «شارك موقعي» (DINAR_MY_PLACE, off by default).
    placeSharing: myPlaceEnabled(),
    // G-10: email signup (deferred-phone launch mode) and password reset by email code.
    emailSignup: emailAuthEnabled() && phoneVerificationDeferred(),
    passwordReset: emailAuthEnabled(),
  });
});
const phoneVerificationChallengeLimit = createAuthRateLimitMiddleware((req) => {
  try {
    const phone = normalizePhone(
      req.body?.phoneCountryCode,
      req.body?.phoneNumber,
    );
    return {
      scope: AUTH_RATE_LIMIT_SCOPE.phoneVerificationPhone,
      value: phone.normalizedPhone,
    };
  } catch {
    return undefined;
  }
});
const phoneVerificationCodeLimit = createAuthRateLimitMiddleware((req) =>
  typeof req.body?.challengeId === "string" &&
  /^[0-9a-f-]{36}$/i.test(req.body.challengeId)
    ? {
        scope: AUTH_RATE_LIMIT_SCOPE.phoneVerificationChallenge,
        value: req.body.challengeId,
      }
    : undefined,
);

router.post(
  "/auth/phone-verification/challenges",
  phoneVerificationChallengeLimit,
  async (req, res): Promise<void> => {
    const parsed = RequestPhoneVerificationChallengeBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "أدخل رقم هاتف صالحًا" });
      return;
    }
    let phone;
    try {
      phone = normalizePhone(
        parsed.data.phoneCountryCode,
        parsed.data.phoneNumber,
      );
    } catch {
      res.status(400).json({ error: "رقم الهاتف غير صالح للدولة المختارة" });
      return;
    }
    const provider = getPhoneVerificationProvider();
    if (!provider) {
      res.status(503).json({ error: "خدمة التحقق من الهاتف غير مهيأة" });
      return;
    }

    const now = new Date();
    const challengeId = randomUUID();
    const code = newPhoneVerificationCode();
    const expiresAt = new Date(now.getTime() + PHONE_VERIFICATION_CODE_TTL_MS);
    await db
      .delete(phoneVerificationChallenges)
      .where(
        lte(
          phoneVerificationChallenges.expiresAt,
          new Date(now.getTime() - 24 * 60 * 60 * 1000),
        ),
      );
    await db.insert(phoneVerificationChallenges).values({
      id: challengeId,
      phoneHash: phoneVerificationDigest("phone", phone.normalizedPhone),
      codeHash: phoneVerificationDigest("code", `${challengeId}\0${code}`),
      expiresAt,
    });

    try {
      const delivery = await provider.sendCode(phone.normalizedPhone, code);
      const response = RequestPhoneVerificationChallengeResponse.parse({
        challengeId,
        expiresAt: expiresAt.toISOString(),
        // The development code is returned only by a development deployment, never by one
        // labelled staging or production (DINAR_DEPLOYMENT_ENV), whatever NODE_ENV says.
        ...((process.env.NODE_ENV === "development" ||
        process.env.NODE_ENV === "test") && providerDeploymentEnvironment() === "development"
          ? delivery
          : {}),
      });
      res.status(202).json(response);
    } catch {
      await db
        .update(phoneVerificationChallenges)
        .set({ codeHash: null, expiresAt: new Date(), updatedAt: new Date() })
        .where(eq(phoneVerificationChallenges.id, challengeId));
      req.log.warn(
        { provider: "phone-verification" },
        "Phone verification delivery failed",
      );
      res.status(503).json({ error: "تعذر إرسال رمز التحقق حاليًا" });
    }
  },
);

router.post(
  "/auth/phone-verification/challenges/verify",
  phoneVerificationCodeLimit,
  async (req, res): Promise<void> => {
    const parsed = VerifyPhoneVerificationChallengeBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "رمز التحقق غير صالح أو منتهي الصلاحية" });
      return;
    }

    const now = new Date();
    const verificationToken = newRegistrationVerificationToken();
    const verified = await db.transaction(async (tx) => {
      const [challenge] = await tx
        .select()
        .from(phoneVerificationChallenges)
        .where(
          and(
            eq(phoneVerificationChallenges.id, parsed.data.challengeId),
            isNull(phoneVerificationChallenges.verifiedAt),
            isNull(phoneVerificationChallenges.consumedAt),
            isNotNull(phoneVerificationChallenges.codeHash),
            gt(phoneVerificationChallenges.expiresAt, now),
          ),
        )
        .for("update");
      if (
        !challenge?.codeHash ||
        challenge.attempts >= PHONE_VERIFICATION_MAX_ATTEMPTS
      ) {
        return false;
      }

      if (
        !matchesPhoneVerificationCode(
          challenge.codeHash,
          challenge.id,
          parsed.data.code,
        )
      ) {
        await tx
          .update(phoneVerificationChallenges)
          .set({
            attempts: challenge.attempts + 1,
            updatedAt: now,
          })
          .where(eq(phoneVerificationChallenges.id, challenge.id));
        return false;
      }

      await tx
        .update(phoneVerificationChallenges)
        .set({
          codeHash: null,
          registrationTokenHash: phoneVerificationDigest(
            "registration-token",
            verificationToken,
          ),
          verifiedAt: now,
          updatedAt: now,
        })
        .where(eq(phoneVerificationChallenges.id, challenge.id));
      return true;
    });

    if (!verified) {
      res.status(400).json({ error: "رمز التحقق غير صالح أو منتهي الصلاحية" });
      return;
    }
    res.json(
      VerifyPhoneVerificationChallengeResponse.parse({ verificationToken }),
    );
  },
);

/** The market a new account starts in (shared by password and Google sign-up). */
async function resolveSignupMarket(accountCountry: unknown): Promise<{ country: { countryCode: string }; activeMarketId: string } | { status: number; error: string }> {
  const country = typeof accountCountry === "string" ? countryByCode.get(accountCountry) : undefined;
  if (!country?.isSelectable) return { status: 400, error: "الدولة غير متاحة للتسجيل" };
  const [market] = await db
    .select()
    .from(markets)
    .where(
      and(
        eq(markets.countryCode, country.countryCode),
      ),
    );
  const [fallback] = await db.select().from(markets).where(eq(markets.id, DEFAULT_MARKET));
  let activeMarketId = market?.id;
  if (market) {
    const selectedMarket = await resolveMarket(market);
    if (!isMarketAvailable(selectedMarket) && fallback) {
      const fallbackMarket = await resolveMarket(fallback);
      if (isMarketAvailable(fallbackMarket)) activeMarketId = fallback.id;
    }
  } else if (fallback) {
    // Market launch must not gate account creation. If the requested country
    // has no row yet, attach the account to the configured default market even
    // while it is still preparing; transactional routes remain market-gated.
    activeMarketId = fallback.id;
  }
  if (!activeMarketId) return { status: 503, error: "لا يوجد سوق افتراضي متاح حاليًا للتسجيل" };
  return { country, activeMarketId };
}

/** Consumes one verified, unexpired phone challenge for exactly this phone; false if none. */
async function consumePhoneVerification(tx: any, verificationToken: string, normalizedPhone: string, now: Date) {
  const tokenHash = phoneVerificationDigest("registration-token", verificationToken);
  const phoneHash = phoneVerificationDigest("phone", normalizedPhone);
  const [challenge] = await tx
    .select()
    .from(phoneVerificationChallenges)
    .where(
      and(
        eq(phoneVerificationChallenges.registrationTokenHash, tokenHash),
        eq(phoneVerificationChallenges.phoneHash, phoneHash),
        isNotNull(phoneVerificationChallenges.verifiedAt),
        isNull(phoneVerificationChallenges.consumedAt),
        gt(phoneVerificationChallenges.expiresAt, now),
      ),
    )
    .for("update");
  if (!challenge) return false;
  await tx
    .update(phoneVerificationChallenges)
    .set({ consumedAt: now, updatedAt: now })
    .where(eq(phoneVerificationChallenges.id, challenge.id));
  return true;
}

/** One plain sentence per field: which one is wrong and what is expected. */
const REGISTER_FIELD_ERRORS: Record<string, string> = {
  displayName: "اكتب اسمك (من حرفين إلى 80 حرفًا)",
  phoneCountryCode: "اختر رمز الدولة لرقم هاتفك",
  phoneNumber: "أدخل رقم هاتف صحيحًا",
  accountCountry: "اختر دولة الحساب",
  password: "كلمة المرور يجب أن تكون من 12 إلى 128 حرفًا",
  confirmPassword: "كلمتا المرور غير متطابقتين",
  acceptTerms: "يلزم الموافقة على الشروط",
};
router.post("/auth/register", registrationLimit, async (req, res) => {
  const parsed = RegisterAccountBody.safeParse(req.body);
  if (!parsed.success) {
    const field = String(parsed.error.issues[0]?.path[0] ?? "");
    res.status(400).json({ error: REGISTER_FIELD_ERRORS[field] ?? "راجع بيانات التسجيل وتحقق من ملكية رقم الهاتف", ...(REGISTER_FIELD_ERRORS[field] ? { field } : {}) });
    return;
  }
  const b = parsed.data;
  let phone;
  try {
    phone = normalizePhone(b.phoneCountryCode, b.phoneNumber);
  } catch {
    res.status(400).json({ error: "رقم الهاتف غير صالح للدولة المختارة", field: "phoneNumber" });
    return;
  }
  const wrong =
    typeof b.displayName !== "string" || b.displayName.trim().length < 2 || b.displayName.length > 80 ? "displayName"
    : typeof b.password !== "string" || b.password.length < 12 || b.password.length > 128 ? "password"
    : b.password !== b.confirmPassword ? "confirmPassword"
    : b.acceptTerms !== true ? "acceptTerms"
    : undefined;
  if (wrong) {
    res.status(400).json({ error: REGISTER_FIELD_ERRORS[wrong], field: wrong });
    return;
  }
  // Owner decision 2026-11-25: every country may use Jassim (marketplace, cash sales). Provider
  // restrictions apply only where that provider is used (Whop payments check the country there).
  const signupMarket = await resolveSignupMarket(b.accountCountry);
  if ("error" in signupMarket) {
    res.status(signupMarket.status).json({ error: signupMarket.error });
    return;
  }
  const { country, activeMarketId } = signupMarket;
  // G-10: an email-verification ticket is honoured only with the flag on and the deferred-phone
  // mode; otherwise the field is ignored and today's phone rules apply unchanged.
  let emailSignup: string | undefined;
  const emailToken = (req.body as { emailVerificationToken?: unknown })?.emailVerificationToken;
  if (emailToken !== undefined && emailAuthEnabled() && phoneVerificationDeferred()) {
    const ticket = readEmailTicket(emailToken, "signup-verified");
    const confirm = (req.body as { phoneNumberConfirm?: unknown })?.phoneNumberConfirm;
    let confirmed = false;
    try { confirmed = normalizePhone(b.phoneCountryCode, confirm).normalizedPhone === phone.normalizedPhone; } catch { confirmed = false; }
    if (!ticket) { res.status(400).json({ error: "رمز التحقق من البريد غير صالح أو منتهي الصلاحية" }); return; }
    if (!confirmed) { res.status(400).json({ error: "اكتب رقم الهاتف مرتين بالشكل نفسه" }); return; }
    emailSignup = ticket.email;
  }
  // No code proves this phone: what bounds invented accounts is the address they come from.
  if (phoneVerificationRequired() && phoneSignupUnverified() && !emailSignup && !b.verificationToken) {
    const limited = await consumeRateLimit([{ scope: AUTH_RATE_LIMIT_SCOPE.signupAddressDay, value: signupAddress(req.ip || req.socket.remoteAddress || "") }], 86_400, SIGNUPS_PER_ADDRESS_A_DAY);
    if (limited) {
      res.set("Retry-After", String(limited.retryAfterSeconds)).status(429).json({ error: "أُنشئت حسابات كثيرة من شبكتك اليوم. سجّل عبر Google، أو حاول غدًا.", code: "SIGNUP_ADDRESS_LIMIT" });
      return;
    }
  }
  const passwordHash = await hashPassword(b.password);
  const user = await db.transaction(async (tx) => {
    const now = new Date();
    let phoneVerified = false;
    if (emailSignup) {
      // G-10: verified email + phone typed twice (unverified), only in the deferred-phone launch mode.
    } else if (b.verificationToken) {
      if (!(await consumePhoneVerification(tx, b.verificationToken, phone.normalizedPhone, now))) return { kind: "unverified" as const };
      phoneVerified = true;
    } else if (phoneCodeAsked()) {
      return { kind: "unverified" as const };
    }

    const [created] = await tx
      .insert(users)
      .values({
        id: randomUUID(),
        displayName: b.displayName.trim(),
        ...phone,
        accountCountry: country.countryCode,
        activeMarketId,
        passwordHash,
        phoneVerified,
        ...(emailSignup ? { email: emailSignup, emailVerifiedAt: now } : {}),
      })
      .onConflictDoNothing()
      .returning();
    if (!created) {
      const [samePhone] = await tx.select({ id: users.id }).from(users).where(eq(users.normalizedPhone, phone.normalizedPhone)).limit(1);
      return { kind: "duplicate" as const, phone: Boolean(samePhone) };
    }
    await grantPremiumTrialAtSignup(tx, created.id, now);
    // acceptTerms covers every policy version that requires acceptance; the append-only
    // consent ledger records the same explicit signup decision with its content hash.
    const consentRows = await signupConsentRows(created.id, tx, "PHONE");
    await tx.insert(policyAcceptances).values(
      consentRows.map((row) => ({
        userId: created.id,
        policyKey: row.policyKey,
        policyVersion: row.policyVersion,
      })),
    );
    await tx.insert(policyConsentEvents).values(consentRows);
    return { kind: "created" as const, user: created };
  });
  if (user.kind === "unverified") {
    res.status(400).json({
      error: "يلزم التحقق من ملكية رقم الهاتف قبل إنشاء الحساب",
    });
    return;
  }
  if (user.kind === "duplicate") {
    // Owner decision 2026-12-24: say what is wrong. Attempts per phone stay rate limited.
    res.status(409).json(user.phone
      ? { error: "رقم الهاتف هذا مسجّل بحساب موجود. سجّل الدخول به، أو استخدم رقمًا آخر.", code: "PHONE_ALREADY_REGISTERED", field: "phoneNumber" }
      : { error: "هذا البريد مرتبط بحساب موجود. سجّل الدخول به، أو استخدم بريدًا آخر.", code: "EMAIL_ALREADY_REGISTERED" });
    return;
  }
  if (req.actor && req.actor.id !== user.user.id)
    await invalidateSellerEmployeeSessionsForActor(req.actor.id, "ACCOUNT_SWITCH");
  res.status(201).json({
    user: await startSession(
      res,
      user.user,
      req.cookies?.[GUEST_MARKET_COOKIE],
    ),
  });
});
// ─── Sign in with Google (identity only; phone ownership is still verified by SMS) ──────────────
const GoogleSignInBody = z.object({ idToken: z.string().min(20).max(4096) }).strict();
const GoogleCompleteBody = z
  .object({
    displayName: z.string().trim().min(2).max(80).optional(),
    phoneCountryCode: z.string().min(1).max(5),
    phoneNumber: z.string().min(1).max(32),
    accountCountry: z.string().min(2).max(3),
    acceptTerms: z.literal(true),
    verificationToken: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    phoneNumberConfirm: z.string().min(1).max(32).optional(),
  })
  .strict();
const pendingCookieOptions = { ...cookieOptions, sameSite: "strict" as const, maxAge: PENDING_TICKET_TTL_MS };

function requireGoogle() {
  const clientId = googleClientId();
  if (!clientId) throw Object.assign(new Error("تسجيل الدخول بحساب Google غير مفعّل."), { status: 503, code: "GOOGLE_SIGN_IN_DISABLED", expose: true });
  return clientId;
}

router.post("/auth/google", registrationLimit, async (req, res): Promise<void> => {
  const clientId = requireGoogle();
  const body = GoogleSignInBody.safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: "طلب Google غير صالح" });
    return;
  }
  const identity = await verifyGoogleIdToken(body.data.idToken, { clientId });
  const [linked] = await db
    .select({ user: users, identityId: accountIdentities.id })
    .from(accountIdentities)
    .innerJoin(users, eq(users.id, accountIdentities.userId))
    .where(and(eq(accountIdentities.provider, GOOGLE_PROVIDER), eq(accountIdentities.subject, identity.subject)))
    .limit(1);
  res.set("Cache-Control", "no-store");
  if (linked) {
    if (!canHoldSession(linked.user.status) || !canIssueSession(linked.user)) {
      res.status(403).json({ error: "لا يمكن تسجيل الدخول بهذا الحساب حاليًا." });
      return;
    }
    await db.update(accountIdentities).set({ lastUsedAt: new Date(), updatedAt: new Date() }).where(eq(accountIdentities.id, linked.identityId));
    res.clearCookie(GOOGLE_PENDING_COOKIE, pendingCookieOptions);
    if (req.actor && req.actor.id !== linked.user.id) await invalidateSellerEmployeeSessionsForActor(req.actor.id, "ACCOUNT_SWITCH");
    res.json({ status: "SIGNED_IN", user: await startSession(res, linked.user, req.cookies?.[GUEST_MARKET_COOKIE]) });
    return;
  }
  // Not linked yet: nothing is created. The browser keeps a short-lived signed ticket and must
  // now prove phone ownership through the existing SMS challenge.
  res.cookie(GOOGLE_PENDING_COOKIE, issuePendingTicket(identity), pendingCookieOptions);
  res.json({ status: "PHONE_VERIFICATION_REQUIRED", email: identity.email, name: identity.name, phoneMode: phoneVerificationDeferred() ? "CONFIRM_TWICE" : "SMS" });
});

router.post("/auth/google/complete", registrationLimit, async (req, res): Promise<void> => {
  requireGoogle();
  res.set("Cache-Control", "no-store");
  const identity = readPendingTicket(req.cookies?.[GOOGLE_PENDING_COOKIE]);
  if (!identity) {
    res.status(401).json({ error: "انتهت جلسة Google. سجّل الدخول بحساب Google من جديد." });
    return;
  }
  const parsed = GoogleCompleteBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: "راجع رقم الهاتف ورمز التحقق والموافقة على الشروط" });
    return;
  }
  const b = parsed.data;
  let phone;
  try {
    phone = normalizePhone(b.phoneCountryCode, b.phoneNumber);
  } catch {
    res.status(400).json({ error: "رقم الهاتف غير صالح للدولة المختارة" });
    return;
  }
  // Deferred mode: no SMS. The phone is typed twice and kept as an UNVERIFIED contact number; the
  // Google-verified email is the account's proof of identity. Without a verified Google email there
  // is no account.
  const deferred = phoneVerificationDeferred() && !b.verificationToken;
  if (deferred) {
    let confirm;
    try {
      confirm = b.phoneNumberConfirm ? normalizePhone(b.phoneCountryCode, b.phoneNumberConfirm) : undefined;
    } catch {
      confirm = undefined;
    }
    if (!confirm || confirm.normalizedPhone !== phone.normalizedPhone) {
      res.status(400).json({ error: "رقما الهاتف غير متطابقين. اكتب رقمك مرتين بنفس الطريقة.", code: "PHONE_CONFIRMATION_MISMATCH" });
      return;
    }
    if (!identity.email) {
      res.status(400).json({ error: "حساب Google هذا بلا بريد موثّق. استخدم حسابًا آخر.", code: "GOOGLE_EMAIL_REQUIRED" });
      return;
    }
  } else if (!b.verificationToken) {
    res.status(400).json({ error: "يلزم التحقق من ملكية رقم الهاتف برمز SMS صالح" });
    return;
  }
  const signupMarket = await resolveSignupMarket(b.accountCountry);
  if ("error" in signupMarket) {
    res.status(signupMarket.status).json({ error: signupMarket.error });
    return;
  }
  // Google users sign in with Google; the password is random and unknown (reset sets a real one).
  const passwordHash = await hashPassword(randomBytes(32).toString("base64url"));
  const result = await db.transaction(async (tx) => {
    const now = new Date();
    if (!deferred && !(await consumePhoneVerification(tx, b.verificationToken!, phone.normalizedPhone, now))) return { kind: "unverified" as const };
    const [existing] = await tx.select().from(users).where(eq(users.normalizedPhone, phone.normalizedPhone)).for("update").limit(1);
    let user = existing;
    let kind: "LINKED" | "CREATED" = "LINKED";
    // An unverified phone proves nothing: it never links to (or takes over) an existing account.
    if (existing && deferred) return { kind: "phone_taken" as const };
    if (deferred) {
      const [emailOwner] = await tx.select({ id: users.id }).from(users).where(eq(users.email, identity.email!.toLowerCase())).limit(1);
      if (emailOwner) return { kind: "conflict" as const };
    }
    if (existing) {
      // The SMS code just proved ownership of this account's phone: linking is allowed, once.
      if (!canHoldSession(existing.status)) return { kind: "blocked" as const };
      if (!existing.phoneVerified) await tx.update(users).set({ phoneVerified: true }).where(eq(users.id, existing.id));
    } else {
      const displayName = (b.displayName ?? identity.name ?? "").trim();
      if (displayName.length < 2) return { kind: "name" as const };
      const [created] = await tx
        .insert(users)
        .values({
          id: randomUUID(),
          displayName: displayName.slice(0, 80),
          ...phone,
          accountCountry: signupMarket.country.countryCode,
          activeMarketId: signupMarket.activeMarketId,
          passwordHash,
          phoneVerified: !deferred,
          ...(deferred ? { email: identity.email!.toLowerCase(), emailVerifiedAt: now } : {}),
        })
        .onConflictDoNothing({ target: users.normalizedPhone })
        .returning();
      if (!created) return { kind: "duplicate" as const };
      await grantPremiumTrialAtSignup(tx, created.id, now);
      const consentRows = await signupConsentRows(created.id, tx, "GOOGLE");
      await tx.insert(policyAcceptances).values(consentRows.map((row) => ({ userId: created.id, policyKey: row.policyKey, policyVersion: row.policyVersion })));
      await tx.insert(policyConsentEvents).values(consentRows);
      user = created;
      kind = "CREATED";
    }
    const [identityRow] = await tx
      .insert(accountIdentities)
      .values({ id: randomUUID(), userId: user!.id, provider: GOOGLE_PROVIDER, subject: identity.subject, email: identity.email, emailVerified: true, lastUsedAt: now })
      .onConflictDoNothing()
      .returning();
    // The Google account is already linked elsewhere, or this account already has another one.
    if (!identityRow) return { kind: "conflict" as const };
    return { kind, user: user! };
  });
  if (result.kind === "unverified") {
    res.status(400).json({ error: "يلزم التحقق من ملكية رقم الهاتف برمز SMS صالح" });
    return;
  }
  if (result.kind === "phone_taken") {
    res.status(409).json({ error: "رقم الهاتف هذا مسجّل بحساب آخر. إن كان حسابك فسجّل الدخول بكلمة المرور، أو تواصل مع الدعم.", code: "PHONE_ALREADY_REGISTERED" });
    return;
  }
  if (result.kind === "name") {
    res.status(400).json({ error: "اكتب اسمك (حرفان على الأقل)" });
    return;
  }
  if (result.kind === "blocked") {
    res.status(403).json({ error: "لا يمكن ربط هذا الحساب حاليًا." });
    return;
  }
  if (result.kind === "duplicate" || result.kind === "conflict") {
    res.status(409).json({ error: "حساب Google هذا أو رقم الهاتف مرتبط بحساب آخر. سجّل الدخول بالطريقة المعتادة." });
    return;
  }
  res.clearCookie(GOOGLE_PENDING_COOKIE, pendingCookieOptions);
  if (req.actor && req.actor.id !== result.user.id) await invalidateSellerEmployeeSessionsForActor(req.actor.id, "ACCOUNT_SWITCH");
  res.status(result.kind === "CREATED" ? 201 : 200).json({ status: result.kind, user: await startSession(res, result.user, req.cookies?.[GUEST_MARKET_COOKIE]) });
});

router.post("/auth/login", loginLimit, async (req, res): Promise<void> => {
  const parsed = LoginAccountBody.safeParse(req.body);
  if (!parsed.success) {
    const phoneWrong = parsed.error.issues.some((issue) => String(issue.path[0]).startsWith("phone"));
    res.status(401).json(phoneWrong ? { error: "أدخل رقم هاتف صحيحًا", field: "phoneNumber" } : { error: "كلمة المرور غير صحيحة", field: "password" });
    return;
  }
  let phone;
  try {
    phone = normalizePhone(
      parsed.data.phoneCountryCode,
      parsed.data.phoneNumber,
    );
  } catch {
    res.status(401).json({ error: "رقم الهاتف غير صالح للدولة المختارة", field: "phoneNumber" });
    return;
  }
  const [user] = await db
    .select()
    .from(users)
    .where(eq(users.normalizedPhone, phone.normalizedPhone));
  const password = parsed.data.password;
  const valid =
    typeof password === "string" &&
    password.length <= 128 &&
    (await verifyPassword(
      password,
      user?.passwordHash ??
        "scrypt:00000000000000000000000000000000:" + "00".repeat(64),
    ));
  // Owner request 2026-12-24: say what is wrong. Where sign-up asks for a phone code, nobody without the
  // phone can learn that a number has an account, so sign-in keeps one answer for both mistakes. Where it
  // asks for none, sign-up tells it already and sign-in may be exact. The limits above bound the guessing.
  if (!user || !valid) {
    if (phoneCodeAsked()) res.status(401).json({ error: "رقم الهاتف أو كلمة المرور غير صحيحة. راجع رمز الدولة والرقم ثم كلمة المرور." });
    else if (!user) res.status(401).json({ error: "لا يوجد حساب بهذا الرقم. تأكد من الرقم ورمز الدولة، أو أنشئ حسابًا جديدًا.", code: "PHONE_NOT_REGISTERED", field: "phoneNumber" });
    else res.status(401).json({ error: "كلمة المرور غير صحيحة", code: "WRONG_PASSWORD", field: "password" });
    return;
  }
  // Only the holder of the password learns this.
  if (!canHoldSession(user.status)) {
    res.status(401).json({ error: "هذا الحساب موقوف أو مغلق. تواصل مع الدعم.", code: "ACCOUNT_NOT_ACTIVE" });
    return;
  }
  let sessionUser = user;
  if (!user.phoneVerified && phoneVerificationRequired() && !canIssueSession(user)) {
    if (!parsed.data.verificationToken) {
      res.status(401).json({ error: "لم تتحقق من رقم هاتفك بعد. أرسل رمز التحقق إليه من هذه الصفحة ثم سجّل الدخول.", code: "PHONE_NOT_VERIFIED" });
      return;
    }
    const tokenHash = phoneVerificationDigest(
      "registration-token",
      parsed.data.verificationToken,
    );
    const phoneHash = phoneVerificationDigest("phone", phone.normalizedPhone);
    const now = new Date();
    const verifiedUser = await db.transaction(async (tx) => {
      const [challenge] = await tx
        .select()
        .from(phoneVerificationChallenges)
        .where(
          and(
            eq(phoneVerificationChallenges.registrationTokenHash, tokenHash),
            eq(phoneVerificationChallenges.phoneHash, phoneHash),
            isNotNull(phoneVerificationChallenges.verifiedAt),
            isNull(phoneVerificationChallenges.consumedAt),
            gt(phoneVerificationChallenges.expiresAt, now),
          ),
        )
        .for("update");
      if (!challenge) return undefined;
      await tx
        .update(phoneVerificationChallenges)
        .set({ consumedAt: now, updatedAt: now })
        .where(eq(phoneVerificationChallenges.id, challenge.id));
      const [verified] = await tx
        .update(users)
        .set({ phoneVerified: true, updatedAt: now })
        .where(eq(users.id, user.id))
        .returning();
      return verified;
    });
    if (!verifiedUser) {
      res.status(401).json({ error: "انتهت صلاحية التحقق من رقم هاتفك. أرسل رمزًا جديدًا.", code: "PHONE_NOT_VERIFIED" });
      return;
    }
    sessionUser = verifiedUser;
  }
  if (req.actor && req.actor.id !== sessionUser.id)
    await invalidateSellerEmployeeSessionsForActor(req.actor.id, "ACCOUNT_SWITCH");
  else if (
    req.actor &&
    typeof req.cookies?.[GUEST_MARKET_COOKIE] === "string" &&
    req.cookies[GUEST_MARKET_COOKIE] !== req.actor.activeMarketId
  )
    await invalidateSellerEmployeeSessionsForActor(req.actor.id, "MARKET_CHANGE");
  if (req.sessionHash)
    await db.delete(sessions).where(eq(sessions.id, req.sessionHash));
  res.json({
    user: await startSession(
      res,
      sessionUser,
      req.cookies?.[GUEST_MARKET_COOKIE],
    ),
  });
});
/** A trial account's sign-in link, on Acceptance only (lib/trial-accounts.ts). */
router.get("/auth/trial/:token", async (req, res): Promise<void> => {
  const page = (status: number, text: string) =>
    void res.status(status).type("html").set("Cache-Control", "no-store").send(`<!doctype html><html lang="ar" dir="rtl"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>جاسم</title><p style="font:18px/1.8 system-ui;padding:24px;max-width:36rem;margin:auto">${text}</p></html>`);
  if (!sandboxPaymentsEnabled()) return page(404, "الصفحة غير موجودة.");
  if (req.method !== "GET") return void res.status(204).end();
  // Opening the link where someone is signed in as themself would sign them out: the link stays unused.
  if (req.actor && !isTrialPerson(req.actor.id)) return page(409, "أنت داخل بحسابك هنا. انسخ الرابط وافتحه في نافذة خاصة أو متصفح آخر. الرابط ما زال صالحًا.");
  const user = await trialLinkPerson(String(req.params.token).slice(0, 100));
  // An ended link opened again where it already signed this person in: they are in.
  if (!user && req.actor) return void res.set("Cache-Control", "no-store").redirect(303, "/");
  if (!user || user.status !== "ACTIVE") return page(410, "انتهى هذا الرابط. اطلب رابطًا جديدًا من جاسم: «أعطني حسابات التجربة».");
  await startSession(res, user);
  res.set("Cache-Control", "no-store").set("Referrer-Policy", "no-referrer").redirect(303, "/");
});
router.post("/auth/logout", async (req, res) => {
  if (req.actor)
    await invalidateSellerEmployeeSessionsForActor(req.actor.id, "LOGOUT");
  if (req.sessionHash)
    await db.delete(sessions).where(eq(sessions.id, req.sessionHash));
  res.clearCookie("bdinar_session", cookieOptions);
  res.json({ ok: true });
});
router.get("/countries", (_req, res) => res.json(countries));
router.get("/markets", async (_req, res) => res.json(await publicMarkets()));
router.patch("/account/market", async (req, res): Promise<void> => {
  const marketId =
    typeof req.body?.marketId === "string" ? req.body.marketId.trim() : "";
  if (!marketId || marketId.length > 32) {
    res.status(400).json({ error: "السوق غير موجود" });
    return;
  }
  const [market] = await db
    .select()
    .from(markets)
    .where(eq(markets.id, marketId));
  if (!market) {
    res.status(400).json({ error: "السوق غير موجود" });
    return;
  }
  const resolved = await resolveMarket(market);
  if (!isMarketAvailable(resolved)) {
    res.status(409).json({ error: "هذا السوق غير متاح للتصفح حاليًا. اختر سوقًا نشطًا بسعر وحدة معتمد." });
    return;
  }
  if (!req.actor) {
    res.cookie(GUEST_MARKET_COOKIE, market.id, {
      ...cookieOptions,
      maxAge: 30 * 86400000,
    });
    res.json({ marketId: market.id });
    return;
  }
  if (req.actor.activeMarketId !== market.id)
    await invalidateSellerEmployeeSessionsForActor(req.actor.id, "MARKET_CHANGE");
  const [user] = await db
    .update(users)
    .set({ activeMarketId: market.id, updatedAt: new Date() })
    .where(eq(users.id, req.actor!.id))
    .returning();
  res.json({ user: safeUser(user) });
});
router.patch("/account/profile", requireAuth, async (req, res) => {
  const { displayName, city, area } = req.body;
  if (
    typeof displayName !== "string" ||
    displayName.trim().length < 2 ||
    displayName.length > 80 ||
    typeof city !== "string" ||
    city.length > 100 ||
    typeof area !== "string" ||
    area.length > 100
  ) {
    res.status(400).json({ error: "راجع الاسم والمدينة والمنطقة" });
    return;
  }
  const [user] = await db
    .update(users)
    .set({
      displayName: displayName.trim(),
      city: city.trim(),
      area: area.trim(),
      updatedAt: new Date(),
    })
    .where(eq(users.id, req.actor!.id))
    .returning();
  res.json({ user: safeUser(user) });
});
router.post(
  "/account/password",
  requireAuth,
  passwordChangeLimit,
  async (req, res) => {
  const { currentPassword, password, confirmPassword } = req.body;
  if (
    typeof currentPassword !== "string" ||
    currentPassword.length > 128 ||
    typeof password !== "string" ||
    password.length < 12 ||
    password.length > 128 ||
    password !== confirmPassword
  ) {
    res
      .status(400)
      .json({
        error:
          "راجع كلمة المرور الحالية والجديدة وتأكيدها (12 حرفًا على الأقل)",
      });
    return;
  }
  if (!(await verifyPassword(currentPassword, req.actor!.passwordHash))) {
    res.status(400).json({ error: "كلمة المرور الحالية غير صحيحة" });
    return;
  }
  const passwordHash = await hashPassword(password);
  await db.transaction(async (tx) => {
    await invalidateSellerEmployeeSessionsForActorTx(tx, req.actor!.id, "LOGOUT");
    await tx
      .update(users)
      .set({ passwordHash, updatedAt: new Date() })
      .where(eq(users.id, req.actor!.id));
    await tx.delete(sessions).where(eq(sessions.userId, req.actor!.id));
  });
  res.clearCookie("bdinar_session", cookieOptions);
  res.json({ ok: true });
  },
);
// ─── G-10: email signup code and password reset (DINAR_EMAIL_SIGNUP; 404 when off) ─────────────
const EMAIL_SIGNUP_COOKIE = "bdinar_email_signup";
const EMAIL_RESET_COOKIE = "bdinar_email_reset";
const emailCookieOptions = { ...cookieOptions, sameSite: "strict" as const, maxAge: EMAIL_CODE_TTL_MS };
const EMAIL_ACCEPTED = { ok: true, message: "إذا كان البريد صالحًا فسيصلك رمز خلال دقائق." };
const emailLimit = createAuthRateLimitMiddleware((req) => {
  const email = normalizeEmail(req.body?.email);
  return email ? { scope: "email-auth", value: email } : undefined;
});
/** Tests replace the sender; production keeps the Resend gate (staging allowlist only). */
let emailSender: (input: Parameters<typeof sendResendEmail>[0]) => Promise<unknown> = (input) => sendResendEmail(input);
export function setEmailSenderForTests(sender: typeof emailSender) { emailSender = sender; }
async function sendQuietly(input: Parameters<typeof sendResendEmail>[0]) {
  try { await emailSender(input); } catch (error) {
    // Never revealed to the caller: the response is identical whether or not delivery happened.
    console.warn("[auth] email delivery failed", (error as { code?: string })?.code ?? "EMAIL_DELIVERY");
  }
}
/** Six-digit code attempts per email: far below the 10^6 code space. */
async function codeAttemptAllowed(email: string) {
  return (await consumeRateLimit([{ scope: "email-code", value: email }], 900, 5)) === null;
}
const emailFeatureGate: RequestHandler = (_req, res, next) => {
  if (!emailAuthEnabled()) { res.status(404).json({ error: "غير متاح" }); return; }
  next();
};
const EmailBody = z.object({ email: z.string().max(320) }).strict();
const EmailCodeBody = z.object({ email: z.string().max(320), code: z.string().regex(/^\d{6}$/) }).strict();
const ResetBody = z.object({ email: z.string().max(320), code: z.string().regex(/^\d{6}$/), password: z.string().min(12).max(128), confirmPassword: z.string().max(128) }).strict();

router.post("/auth/email/challenge", emailFeatureGate, emailLimit, async (req, res): Promise<void> => {
  const parsed = EmailBody.safeParse(req.body);
  const email = parsed.success ? normalizeEmail(parsed.data.email) : undefined;
  if (!email || !phoneVerificationDeferred()) { res.status(400).json({ error: "البريد الإلكتروني غير صالح" }); return; }
  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  const code = newEmailVerificationCode();
  res.cookie(EMAIL_SIGNUP_COOKIE, issueEmailTicket({ purpose: "signup-code", email, code, ttlMs: EMAIL_CODE_TTL_MS }), emailCookieOptions);
  const message = existing ? renderAccountExistsEmail() : renderVerificationEmail(code);
  await sendQuietly({ to: email, ...message, idempotencyKey: `signup:${randomUUID()}` });
  res.status(202).json(EMAIL_ACCEPTED);
});

router.post("/auth/email/verify", emailFeatureGate, emailLimit, async (req, res): Promise<void> => {
  const parsed = EmailCodeBody.safeParse(req.body);
  const email = parsed.success ? normalizeEmail(parsed.data.email) : undefined;
  if (!parsed.success || !email) { res.status(400).json({ error: "الرمز غير صالح" }); return; }
  if (!(await codeAttemptAllowed(email))) { res.status(429).json({ error: "محاولات كثيرة. حاول لاحقًا." }); return; }
  const ticket = readEmailTicket(req.cookies?.[EMAIL_SIGNUP_COOKIE], "signup-code", { email, code: parsed.data.code });
  if (!ticket) { res.status(400).json({ error: "رمز التحقق غير صالح أو منتهي الصلاحية" }); return; }
  res.clearCookie(EMAIL_SIGNUP_COOKIE, { ...cookieOptions, sameSite: "strict" as const });
  res.json({ emailVerificationToken: issueEmailTicket({ purpose: "signup-verified", email, ttlMs: EMAIL_VERIFIED_TTL_MS }) });
});

router.post("/auth/password/reset-request", emailFeatureGate, emailLimit, async (req, res): Promise<void> => {
  const parsed = EmailBody.safeParse(req.body);
  const email = parsed.success ? normalizeEmail(parsed.data.email) : undefined;
  if (!email) { res.status(400).json({ error: "البريد الإلكتروني غير صالح" }); return; }
  const [user] = await db.select().from(users).where(and(eq(users.email, email), isNotNull(users.emailVerifiedAt)));
  const eligible = user && user.passwordHash && canHoldSession(user.status) ? user : undefined;
  const code = newEmailVerificationCode();
  // An unknown address still gets a well-formed ticket, bound to a fingerprint that matches nothing.
  const fingerprint = eligible ? passwordFingerprint(eligible.passwordHash!) : randomBytes(24).toString("base64url");
  res.cookie(EMAIL_RESET_COOKIE, issueEmailTicket({ purpose: "reset-code", email, code, fingerprint, ttlMs: EMAIL_CODE_TTL_MS }), emailCookieOptions);
  if (eligible) await sendQuietly({ to: email, ...renderPasswordResetEmail(code), idempotencyKey: `reset:${randomUUID()}` });
  res.status(202).json(EMAIL_ACCEPTED);
});

router.post("/auth/password/reset", emailFeatureGate, emailLimit, async (req, res): Promise<void> => {
  const parsed = ResetBody.safeParse(req.body);
  const email = parsed.success ? normalizeEmail(parsed.data.email) : undefined;
  if (!parsed.success || !email || parsed.data.password !== parsed.data.confirmPassword) {
    res.status(400).json({ error: "راجع الرمز وكلمة المرور (12 حرفًا على الأقل) وتأكيدها" }); return;
  }
  if (!(await codeAttemptAllowed(email))) { res.status(429).json({ error: "محاولات كثيرة. حاول لاحقًا." }); return; }
  const ticket = readEmailTicket(req.cookies?.[EMAIL_RESET_COOKIE], "reset-code", { email, code: parsed.data.code });
  const invalid = () => res.status(400).json({ error: "رمز الاستعادة غير صالح أو منتهي الصلاحية" });
  if (!ticket?.fingerprint) { invalid(); return; }
  const passwordHash = await hashPassword(parsed.data.password);
  const done = await db.transaction(async (tx) => {
    const [user] = await tx.select().from(users).where(and(eq(users.email, email), isNotNull(users.emailVerifiedAt))).for("update");
    if (!user?.passwordHash || !canHoldSession(user.status) || passwordFingerprint(user.passwordHash) !== ticket.fingerprint) return undefined;
    await tx.update(users).set({ passwordHash, updatedAt: new Date() }).where(eq(users.id, user.id));
    await tx.delete(sessions).where(eq(sessions.userId, user.id));
    return user;
  });
  if (!done) { invalid(); return; }
  await invalidateSellerEmployeeSessionsForActor(done.id, "LOGOUT").catch(() => undefined);
  res.clearCookie(EMAIL_RESET_COOKIE, { ...cookieOptions, sameSite: "strict" as const });
  res.json({ ok: true });
});

export default router;
