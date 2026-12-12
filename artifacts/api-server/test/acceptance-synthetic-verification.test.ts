import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ACCEPTANCE_SYNTHETIC_PROVIDER_KEY,
  acceptanceSyntheticRegistration,
  resetSyntheticCodesForTests,
  takeSyntheticCode,
  SYNTHETIC_PHONE_PATTERN,
} from "../src/lib/sms/acceptance-synthetic";
import {
  getPhoneVerificationProvider,
  registerPhoneVerificationProvider,
  unregisterPhoneVerificationProvider,
} from "../src/lib/phone-verification";

/**
 * AS: the Acceptance-only synthetic verification can never serve production or a real number,
 * and a code is readable only with the server secret.
 */
const SECRET = "s".repeat(40);
const full = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  DINAR_ACCEPTANCE_SYNTHETIC_PHONE_VERIFICATION: "true",
  DINAR_PHONE_VERIFICATION_PROVIDER: ACCEPTANCE_SYNTHETIC_PROVIDER_KEY,
  DINAR_ACCEPTANCE_SYNTHETIC_SECRET: SECRET,
  ...extra,
});
const SYNTHETIC = "+96555990123";

function withEnv<T>(vars: Record<string, string | undefined>, run: () => T): T {
  const saved: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(vars)) {
    saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return run();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("AS-01 production never registers it, even with every setting", () => {
  const result = acceptanceSyntheticRegistration(full(), "production");
  assert.ok("problems" in result);
  assert.deepEqual(result.problems, ["DINAR_DEPLOYMENT_ENV"]);
  for (const environment of ["development", undefined] as const)
    assert.ok("problems" in acceptanceSyntheticRegistration(full(), environment));
});

test("AS-02 staging needs the switch, the provider selection and a 32+ character secret", () => {
  assert.deepEqual((acceptanceSyntheticRegistration(full({ DINAR_ACCEPTANCE_SYNTHETIC_PHONE_VERIFICATION: "1" }), "staging") as { problems: string[] }).problems, ["DINAR_ACCEPTANCE_SYNTHETIC_PHONE_VERIFICATION"]);
  assert.deepEqual((acceptanceSyntheticRegistration(full({ DINAR_PHONE_VERIFICATION_PROVIDER: "twilio-messaging" }), "staging") as { problems: string[] }).problems, ["DINAR_PHONE_VERIFICATION_PROVIDER"]);
  assert.deepEqual((acceptanceSyntheticRegistration(full({ DINAR_ACCEPTANCE_SYNTHETIC_SECRET: "short" }), "staging") as { problems: string[] }).problems, ["DINAR_ACCEPTANCE_SYNTHETIC_SECRET"]);
  const ok = acceptanceSyntheticRegistration(full(), "staging");
  assert.ok("registration" in ok);
  assert.equal(ok.registration.mode, "SANDBOX");
  assert.deepEqual(ok.registration.environments, ["staging"]);
});

test("AS-03 a registered synthetic provider is refused by a production deployment", () => {
  const ok = acceptanceSyntheticRegistration(full(), "staging");
  assert.ok("registration" in ok);
  registerPhoneVerificationProvider(ok.registration);
  try {
    withEnv({ ...full(), NODE_ENV: "production", DINAR_DEPLOYMENT_ENV: "production", DINAR_LIVE_PROVIDERS_ENABLED: "true" }, () => {
      assert.equal(getPhoneVerificationProvider(), undefined, "production resolves LIVE only");
    });
    withEnv({ ...full(), NODE_ENV: "production", DINAR_DEPLOYMENT_ENV: "staging" }, () => {
      assert.ok(getPhoneVerificationProvider(), "staging selects it");
    });
  } finally {
    unregisterPhoneVerificationProvider(ACCEPTANCE_SYNTHETIC_PROVIDER_KEY);
  }
});

test("AS-04 it sends nothing and refuses any number outside the reserved range", async () => {
  const ok = acceptanceSyntheticRegistration(full(), "staging");
  assert.ok("registration" in ok);
  const provider = await ok.registration.create();
  await assert.rejects(provider.sendCode("+96555123456", "123456"), /reserved test range/);
  await assert.rejects(provider.sendCode("+96259990123", "123456"), /reserved test range/);
  assert.deepEqual(await provider.sendCode(SYNTHETIC, "654321"), {}, "no code returned to the caller");
});

test("AS-05 a code is read once, only with the server secret, only on staging", async () => {
  resetSyntheticCodesForTests();
  const ok = acceptanceSyntheticRegistration(full(), "staging");
  assert.ok("registration" in ok);
  const provider = await ok.registration.create();
  await provider.sendCode(SYNTHETIC, "111222");
  const read = (env: NodeJS.ProcessEnv, environment: "staging" | "production", presentedSecret: unknown, phone: unknown = SYNTHETIC) =>
    takeSyntheticCode({ env, environment, presentedSecret, phone });
  assert.equal(read(full(), "production", SECRET), undefined, "never on production");
  assert.equal(read(full(), "staging", "wrong-secret-wrong-secret-wrong-secret"), undefined);
  assert.equal(read(full(), "staging", undefined), undefined);
  assert.equal(read(full(), "staging", SECRET, "+96555123456"), undefined);
  assert.equal(read(full({ DINAR_ACCEPTANCE_SYNTHETIC_PHONE_VERIFICATION: "false" }), "staging", SECRET), undefined);
  assert.equal(read(full(), "staging", SECRET), "111222");
  assert.equal(read(full(), "staging", SECRET), undefined, "read once");
});

test("AS-07 the reserved range is a valid Kuwaiti mobile range, so registration accepts it", async () => {
  const { parsePhoneNumberFromString } = await import("libphonenumber-js/max");
  for (const suffix of ["000", "123", "999"]) {
    const phone = `+96555990${suffix}`;
    assert.match(phone, SYNTHETIC_PHONE_PATTERN);
    assert.equal(parsePhoneNumberFromString(phone)?.isValid(), true, phone);
  }
});

await test("AS-06 the operator endpoint answers 404 outside an enabled staging deployment", async () => {
  const { default: app } = await import("../src/app");
  const { pool } = await import("@workspace/db");
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as { port: number }).port;
  try {
    const call = () =>
      fetch(`http://127.0.0.1:${port}/api/acceptance/synthetic-phone-code`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-acceptance-synthetic-secret": SECRET },
        body: JSON.stringify({ phone: SYNTHETIC }),
      });
    // The test process is development: all synthetic settings present still answer 404.
    const response = await withEnv(full(), call);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: "Not found" });
  } finally {
    server.close();
    await pool.end();
  }
});
