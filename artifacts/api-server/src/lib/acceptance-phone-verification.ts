/**
 * Acceptance-only switch that turns phone-ownership verification off (owner decision 2026-12-20:
 * no SMS codes, no email and no Google in Acceptance for now; Production signs up with Google).
 *
 * It is honoured only when BOTH hold:
 *  - the deployment is labelled DINAR_DEPLOYMENT_ENV=staging (the Acceptance label), and
 *  - DINAR_ACCEPTANCE_PHONE_VERIFICATION_OFF=true is set explicitly.
 * A production deployment ignores it even when the variable is present, so it can never weaken
 * Production. Accounts created while it is on keep phoneVerified=false; nothing is rewritten.
 */
export const ACCEPTANCE_PHONE_VERIFICATION_OFF = "DINAR_ACCEPTANCE_PHONE_VERIFICATION_OFF";

export function acceptancePhoneVerificationOff(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DINAR_DEPLOYMENT_ENV === "staging" && env[ACCEPTANCE_PHONE_VERIFICATION_OFF] === "true";
}
