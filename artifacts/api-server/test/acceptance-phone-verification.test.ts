import { test } from "node:test";
import assert from "node:assert/strict";
import { acceptancePhoneVerificationOff } from "../src/lib/acceptance-phone-verification";

test("off only in staging with the explicit switch", () => {
  assert.equal(acceptancePhoneVerificationOff({ DINAR_DEPLOYMENT_ENV: "staging", DINAR_ACCEPTANCE_PHONE_VERIFICATION_OFF: "true" }), true);
});

test("production ignores the switch", () => {
  assert.equal(acceptancePhoneVerificationOff({ DINAR_DEPLOYMENT_ENV: "production", DINAR_ACCEPTANCE_PHONE_VERIFICATION_OFF: "true", NODE_ENV: "production" }), false);
});

test("no label or no switch keeps verification on", () => {
  assert.equal(acceptancePhoneVerificationOff({ DINAR_ACCEPTANCE_PHONE_VERIFICATION_OFF: "true" }), false);
  assert.equal(acceptancePhoneVerificationOff({ DINAR_DEPLOYMENT_ENV: "staging" }), false);
  assert.equal(acceptancePhoneVerificationOff({ DINAR_DEPLOYMENT_ENV: "staging", DINAR_ACCEPTANCE_PHONE_VERIFICATION_OFF: "1" }), false);
});
