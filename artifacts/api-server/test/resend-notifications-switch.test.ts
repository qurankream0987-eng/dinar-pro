/**
 * Owner decision 04/12: Resend sends email confirmation only. Its notification adapter stays in the
 * code but is off unless DINAR_RESEND_NOTIFICATIONS=true, so no notification mail is queued or sent.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { resendNotificationRegistration } from "../src/lib/resend-notifications";
import { resendEmailConfiguration } from "../src/lib/resend-email";

const staging = {
  DINAR_DEPLOYMENT_ENV: "staging",
  RESEND_API_KEY: "re_test_placeholder",
  RESEND_FROM_EMAIL: "noreply@example.com",
  SESSION_SECRET: "x".repeat(48),
  DINAR_EMAIL_STAGING_ALLOWLIST: "tester@example.com",
  JASSIMAI_PUBLIC_URL: "https://staging.example.com",
} as NodeJS.ProcessEnv;

test("RS-1 off by default: a fully configured staging has no Resend notification provider", () => {
  assert.equal(resendNotificationRegistration(staging), undefined);
});

test("RS-2 any value other than true keeps it off", () => {
  for (const value of ["false", "1", "TRUE", "yes", ""]) {
    assert.equal(resendNotificationRegistration({ ...staging, DINAR_RESEND_NOTIFICATIONS: value }), undefined, value);
  }
});

test("RS-3 the switch alone is not enough outside staging", () => {
  assert.equal(resendNotificationRegistration({ ...staging, DINAR_RESEND_NOTIFICATIONS: "true", DINAR_DEPLOYMENT_ENV: "production" }), undefined);
});

test("RS-4 email confirmation is untouched: the Resend email configuration does not read the switch", () => {
  assert.ok(resendEmailConfiguration(staging));
  assert.ok(resendEmailConfiguration({ ...staging, DINAR_RESEND_NOTIFICATIONS: "false" }));
});

test("RS-5 the switch is the only new gate: on, in a configured staging, the adapter registers", () => {
  const registration = resendNotificationRegistration({ ...staging, DINAR_RESEND_NOTIFICATIONS: "true" });
  assert.equal(registration?.providerKey, "resend");
});
