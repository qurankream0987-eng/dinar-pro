import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  DEAL_INBOX_LINK,
  dealThreadLink,
  getPushClientConfig,
  pushEnabled,
  pushStatus,
  resetPushThrottleForTests,
  safeDeepLink,
  shouldThrottlePush,
} from "../src/lib/push";

const SAMPLE_UUID = "11111111-2222-4333-8444-555555555555";

test("push deep links allow unified chat deal inbox and optional inquiryId UUID", () => {
  assert.equal(dealThreadLink(), DEAL_INBOX_LINK);
  assert.equal(dealThreadLink(SAMPLE_UUID), `${DEAL_INBOX_LINK}&inquiryId=${SAMPLE_UUID}`);
  assert.equal(dealThreadLink("not-a-uuid"), DEAL_INBOX_LINK);

  assert.equal(safeDeepLink(DEAL_INBOX_LINK), DEAL_INBOX_LINK);
  assert.equal(safeDeepLink(`${DEAL_INBOX_LINK}&inquiryId=${SAMPLE_UUID}`), `${DEAL_INBOX_LINK}&inquiryId=${SAMPLE_UUID}`);
  assert.equal(safeDeepLink("/account"), "/account");
  assert.equal(safeDeepLink(`/offers/${SAMPLE_UUID}`), `/offers/${SAMPLE_UUID}`);

  // Reject unsafe or unexpected links
  assert.equal(safeDeepLink("https://evil.example/phish"), "/");
  assert.equal(safeDeepLink("/ai?openSurface=deals&inquiryId=bad"), "/");
  assert.equal(safeDeepLink("/admin"), "/");
});

test("push-sw.js SAFE allowlist matches unified chat deal links", () => {
  const swPath = resolve(import.meta.dirname, "../../dinar/public/push-sw.js");
  const swSource = readFileSync(swPath, "utf8");
  const match = swSource.match(/const SAFE = \/(.+)\/;/);
  assert.ok(match, "Expected SAFE regex in push-sw.js");
  const safeRe = new RegExp(match[1]);

  assert.equal(safeRe.test(DEAL_INBOX_LINK), true);
  assert.equal(safeRe.test(`${DEAL_INBOX_LINK}&inquiryId=${SAMPLE_UUID}`), true);
  assert.equal(safeRe.test("/account"), true);
  assert.equal(safeRe.test(`/offers/${SAMPLE_UUID}`), true);
  assert.equal(safeRe.test("https://evil.example"), false);
  assert.equal(safeRe.test("/ai?openSurface=deals&extra=1"), false);
  assert.equal(safeRe.test("/admin/secrets-setup"), false);
});

test("shouldThrottlePush enforces per-recipient/category cap and expires cleanly", () => {
  resetPushThrottleForTests();
  const env = { PUSH_RATE_LIMIT_MAX: "3", PUSH_RATE_LIMIT_WINDOW_MS: "60000" } as NodeJS.ProcessEnv;
  const t0 = 1_000_000;

  assert.equal(shouldThrottlePush("u1", "DEALS", t0, env), false);
  assert.equal(shouldThrottlePush("u1", "DEALS", t0 + 1000, env), false);
  assert.equal(shouldThrottlePush("u1", "DEALS", t0 + 2000, env), false);
  assert.equal(shouldThrottlePush("u1", "DEALS", t0 + 3000, env), true);

  // Separate user and separate category are not affected
  assert.equal(shouldThrottlePush("u2", "DEALS", t0 + 3000, env), false);
  assert.equal(shouldThrottlePush("u1", "BUYER_INTEREST", t0 + 3000, env), false);

  // Window expires -> allowed again
  assert.equal(shouldThrottlePush("u1", "DEALS", t0 + 61_000, env), false);
});

test("push config and status reflect DINAR_PUSH and required Firebase keys", () => {
  const offEnv = {} as NodeJS.ProcessEnv;
  assert.equal(pushEnabled(offEnv), false);
  assert.equal(pushStatus(offEnv), "disabled");
  assert.equal(getPushClientConfig(offEnv).clientConfigured, false);

  const partialEnv = { DINAR_PUSH: "true", VITE_FIREBASE_API_KEY: "k" } as NodeJS.ProcessEnv;
  assert.equal(pushEnabled(partialEnv), true);
  assert.equal(pushStatus(partialEnv), "not_configured");
  assert.equal(getPushClientConfig(partialEnv).clientConfigured, false);

  const fullEnv = {
    DINAR_PUSH: "true",
    FIREBASE_SERVICE_ACCOUNT_JSON: "{}",
    VITE_FIREBASE_API_KEY: "k",
    VITE_FIREBASE_AUTH_DOMAIN: "d.firebaseapp.com",
    VITE_FIREBASE_PROJECT_ID: "p",
    VITE_FIREBASE_MESSAGING_SENDER_ID: "123",
    VITE_FIREBASE_APP_ID: "1:123:web:abc",
    VITE_FIREBASE_VAPID_KEY: "vapid",
  } as NodeJS.ProcessEnv;
  assert.equal(pushStatus(fullEnv), "configured");
  const cfg = getPushClientConfig(fullEnv);
  assert.equal(cfg.clientConfigured, true);
  assert.equal(cfg.vapidKey, "vapid");
  assert.equal(cfg.firebaseConfig?.projectId, "p");
});
