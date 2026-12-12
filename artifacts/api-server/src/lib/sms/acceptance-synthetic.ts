import { timingSafeEqual, createHash } from "node:crypto";
import type { ProviderDeploymentEnvironment, ProviderRegistration } from "../provider-boundaries";
import type { PhoneVerificationProvider } from "../phone-verification";

/**
 * Acceptance-only synthetic phone verification. It exists so browser journeys can create synthetic
 * accounts on the Acceptance deployment without a paid SMS vendor, and it cannot serve real users:
 *
 *  1. It sends nothing. A code is held in memory for a reserved synthetic number range only
 *     (+965 5599 0000 – +965 5599 0999); any other number is refused, so no real person is reached.
 *  2. It registers only when the deployment is labelled DINAR_DEPLOYMENT_ENV=staging, the explicit
 *     switch DINAR_ACCEPTANCE_SYNTHETIC_PHONE_VERIFICATION=true is set, the provider is selected by
 *     DINAR_PHONE_VERIFICATION_PROVIDER, and a server secret of 32+ characters exists.
 *  3. Its registration is SANDBOX for ["staging"]. phone-verification.ts resolves production to LIVE
 *     only, so even a production deployment carrying every setting can never select it.
 *  4. The code is readable once, within its TTL, only through the operator endpoint with the server
 *     secret in a header; nothing a browser sends can enable it or read a code without that secret.
 */
export const ACCEPTANCE_SYNTHETIC_PROVIDER_KEY = "acceptance-synthetic";
export const SYNTHETIC_PHONE_PATTERN = /^\+96555990\d{3}$/;
const CODE_TTL_MS = 10 * 60 * 1000;
const MIN_SECRET_LENGTH = 32;

const pending = new Map<string, { code: string; expiresAt: number }>();

export function acceptanceSyntheticProblems(
  env: NodeJS.ProcessEnv,
  environment: ProviderDeploymentEnvironment | undefined,
): string[] {
  const problems: string[] = [];
  if (environment !== "staging") problems.push("DINAR_DEPLOYMENT_ENV");
  if (env.DINAR_ACCEPTANCE_SYNTHETIC_PHONE_VERIFICATION !== "true") problems.push("DINAR_ACCEPTANCE_SYNTHETIC_PHONE_VERIFICATION");
  if (env.DINAR_PHONE_VERIFICATION_PROVIDER !== ACCEPTANCE_SYNTHETIC_PROVIDER_KEY) problems.push("DINAR_PHONE_VERIFICATION_PROVIDER");
  if ((env.DINAR_ACCEPTANCE_SYNTHETIC_SECRET ?? "").length < MIN_SECRET_LENGTH) problems.push("DINAR_ACCEPTANCE_SYNTHETIC_SECRET");
  return problems;
}

export function acceptanceSyntheticEnabled(env: NodeJS.ProcessEnv, environment: ProviderDeploymentEnvironment | undefined): boolean {
  return acceptanceSyntheticProblems(env, environment).length === 0;
}

class SyntheticPhoneVerificationProvider implements PhoneVerificationProvider {
  async sendCode(normalizedPhone: string, code: string) {
    if (!SYNTHETIC_PHONE_PATTERN.test(normalizedPhone)) throw Object.assign(new Error("Synthetic verification serves only the reserved test range"), { status: 400, expose: true, code: "SYNTHETIC_RANGE_ONLY" });
    pending.set(normalizedPhone, { code, expiresAt: Date.now() + CODE_TTL_MS });
    return {};
  }
}

export function acceptanceSyntheticRegistration(
  env: NodeJS.ProcessEnv,
  environment: ProviderDeploymentEnvironment | undefined,
): { registration: ProviderRegistration<"SMS"> } | { problems: string[] } {
  const problems = acceptanceSyntheticProblems(env, environment);
  if (problems.length) return { problems };
  return {
    registration: {
      family: "SMS",
      providerKey: ACCEPTANCE_SYNTHETIC_PROVIDER_KEY,
      mode: "SANDBOX",
      environments: ["staging"],
      marketIds: ["*"],
      create: () => new SyntheticPhoneVerificationProvider(),
    },
  };
}

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Operator read: once, within TTL, synthetic range only, server secret required. Otherwise undefined. */
export function takeSyntheticCode(input: {
  env: NodeJS.ProcessEnv;
  environment: ProviderDeploymentEnvironment | undefined;
  presentedSecret: unknown;
  phone: unknown;
}): string | undefined {
  if (!acceptanceSyntheticEnabled(input.env, input.environment)) return undefined;
  if (typeof input.presentedSecret !== "string" || typeof input.phone !== "string") return undefined;
  if (!timingSafeEqual(digest(input.presentedSecret), digest(input.env.DINAR_ACCEPTANCE_SYNTHETIC_SECRET!))) return undefined;
  if (!SYNTHETIC_PHONE_PATTERN.test(input.phone)) return undefined;
  const entry = pending.get(input.phone);
  pending.delete(input.phone);
  if (!entry || entry.expiresAt < Date.now()) return undefined;
  return entry.code;
}

export function resetSyntheticCodesForTests() {
  pending.clear();
}
