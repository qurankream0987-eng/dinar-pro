import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import {
  ADMIN_SURFACE_LINK,
  ADS_SURFACE_LINK,
  CONNECT_SURFACE_LINK,
  DEAL_INBOX_LINK,
  ORDERS_SURFACE_LINK,
  PLAN_SURFACE_LINK,
  PUSH_FALLBACK_LINK,
  adminSurfaceLink,
  adsSurfaceLink,
  connectSurfaceLink,
  dealThreadLink,
  orderSurfaceLink,
  planSurfaceLink,
} from "@workspace/global";
import {
  getPushClientConfig,
  pushEnabled,
  pushStatus,
  resetPushThrottleForTests,
  safeDeepLink,
  shouldThrottlePush,
} from "../src/lib/push";

const SAMPLE_UUID = "11111111-2222-4333-8444-555555555555";

function loadSwPushLinks() {
  const path = resolve(import.meta.dirname, "../../dinar/public/push-links.js");
  const code = readFileSync(path, "utf8");
  const sandbox: Record<string, unknown> = { self: {} };
  sandbox.globalThis = sandbox.self;
  vm.runInNewContext(code, sandbox, { filename: "push-links.js" });
  const api = (sandbox.self as { JassimPushLinks?: { safePushLink: (v: unknown) => string } }).JassimPushLinks;
  assert.ok(api?.safePushLink, "Expected JassimPushLinks.safePushLink in push-links.js");
  return api.safePushLink;
}

test("push deep links allow all unified chat surfaces and fall back to /ai", () => {
  assert.equal(dealThreadLink(), DEAL_INBOX_LINK);
  assert.equal(dealThreadLink(SAMPLE_UUID), `${DEAL_INBOX_LINK}&inquiryId=${SAMPLE_UUID}`);
  assert.equal(dealThreadLink("not-a-uuid"), DEAL_INBOX_LINK);
  assert.equal(orderSurfaceLink(SAMPLE_UUID), `${ORDERS_SURFACE_LINK}&orderId=${SAMPLE_UUID}`);
  assert.equal(adsSurfaceLink(SAMPLE_UUID), `${ADS_SURFACE_LINK}&adId=${SAMPLE_UUID}`);
  assert.equal(planSurfaceLink(), PLAN_SURFACE_LINK);
  assert.equal(connectSurfaceLink(SAMPLE_UUID), `${CONNECT_SURFACE_LINK}&integrationId=${SAMPLE_UUID}`);
  assert.equal(adminSurfaceLink(), ADMIN_SURFACE_LINK);

  const valid = [
    "/ai",
    DEAL_INBOX_LINK,
    `${DEAL_INBOX_LINK}&inquiryId=${SAMPLE_UUID}`,
    ORDERS_SURFACE_LINK,
    `${ORDERS_SURFACE_LINK}&orderId=${SAMPLE_UUID}`,
    ADS_SURFACE_LINK,
    `${ADS_SURFACE_LINK}&adId=${SAMPLE_UUID}`,
    PLAN_SURFACE_LINK,
    CONNECT_SURFACE_LINK,
    `${CONNECT_SURFACE_LINK}&integrationId=${SAMPLE_UUID}`,
    ADMIN_SURFACE_LINK,
    "/account",
    `/offers/${SAMPLE_UUID}`,
  ];
  for (const link of valid) {
    assert.equal(safeDeepLink(link), link, `Expected valid link: ${link}`);
  }

  const invalid = [
    "https://evil.example/phish",
    "/ai?openSurface=deals&inquiryId=bad",
    "/ai?openSurface=deals&extra=1",
    "/ai?openSurface=unknown",
    "/admin",
    "/admin/secrets-setup",
    "",
  ];
  for (const link of invalid) {
    assert.equal(safeDeepLink(link), PUSH_FALLBACK_LINK, `Expected fallback for: ${link}`);
  }
});

test("push-links.js used by push-sw.js matches @workspace/global safeDeepLink exactly", () => {
  const swSafe = loadSwPushLinks();
  const cases: unknown[] = [
    "/ai",
    DEAL_INBOX_LINK,
    `${DEAL_INBOX_LINK}&inquiryId=${SAMPLE_UUID}`,
    `${ORDERS_SURFACE_LINK}&orderId=${SAMPLE_UUID}`,
    `${ADS_SURFACE_LINK}&adId=${SAMPLE_UUID}`,
    PLAN_SURFACE_LINK,
    "/ai?openSurface=deliveries",
    "/ai?openSurface=deliveries&x=1",
    `${CONNECT_SURFACE_LINK}&integrationId=${SAMPLE_UUID}`,
    ADMIN_SURFACE_LINK,
    "/account",
    `/offers/${SAMPLE_UUID}`,
    "https://evil.example",
    "/ai?openSurface=deals&extra=1",
    "/admin/secrets-setup",
    null,
    123,
  ];
  for (const c of cases) {
    assert.equal(swSafe(c), safeDeepLink(c), `Mismatch for input: ${String(c)}`);
  }
});

test("push-sw.js imports shared push-links.js and suppresses OS notification when app tab is visible", async () => {
  const swPath = resolve(import.meta.dirname, "../../dinar/public/push-sw.js");
  const swSource = readFileSync(swPath, "utf8");
  assert.match(swSource, /importScripts\("\/push-links\.js"\)/);

  const listeners = new Map<string, (ev: unknown) => void>();
  const shown: Array<{ title: string; options: Record<string, unknown> }> = [];
  const posted: unknown[] = [];
  let visibleClients: Array<{ url: string; visibilityState: string; focused: boolean; postMessage: (m: unknown) => void }> = [];

  const swSafe = loadSwPushLinks();
  const selfObj = {
    location: { origin: "https://jassimai.example" },
    JassimPushLinks: { safePushLink: swSafe },
    addEventListener: (name: string, fn: (ev: unknown) => void) => listeners.set(name, fn),
    clients: { matchAll: async () => visibleClients, openWindow: async () => {} },
    registration: { showNotification: async (title: string, options: Record<string, unknown>) => { shown.push({ title, options }); } },
  };
  vm.runInNewContext(swSource, { self: selfObj, importScripts: () => {}, URL }, { filename: "push-sw.js" });

  const pushHandler = listeners.get("push");
  assert.ok(pushHandler, "Expected push listener");

  // Case 1: visible tab -> postMessage only, zero OS notification
  visibleClients = [{ url: "https://jassimai.example/ai", visibilityState: "visible", focused: true, postMessage: (m) => posted.push(m) }];
  let pending: Promise<unknown> = Promise.resolve();
  pushHandler({
    data: { json: () => ({ notification: { title: "رسالة جديدة", body: "لديك رسالة" }, data: { link: `${DEAL_INBOX_LINK}&inquiryId=${SAMPLE_UUID}`, tag: `deal:${SAMPLE_UUID}` } }) },
    waitUntil: (p: Promise<unknown>) => { pending = p; },
  });
  await pending;
  assert.equal(shown.length, 0);
  assert.equal(posted.length, 1);

  // Case 2: no visible tab -> OS notification with safe link & tag
  visibleClients = [];
  pushHandler({
    data: { json: () => ({ notification: { title: "رسالة جديدة", body: "لديك رسالة" }, data: { link: `${DEAL_INBOX_LINK}&inquiryId=${SAMPLE_UUID}`, tag: `deal:${SAMPLE_UUID}` } }) },
    waitUntil: (p: Promise<unknown>) => { pending = p; },
  });
  await pending;
  assert.equal(shown.length, 1);
  assert.equal(shown[0]!.options.tag, `deal:${SAMPLE_UUID}`);
  assert.equal((shown[0]!.options.data as { link: string }).link, `${DEAL_INBOX_LINK}&inquiryId=${SAMPLE_UUID}`);
});

test("ChatPushPromptCard and Ai.tsx wire shared allowlist and direct deal opening", () => {
  const card = readFileSync(resolve(import.meta.dirname, "../../dinar/src/components/ChatPushPromptCard.tsx"), "utf8");
  assert.match(card, /safeDeepLink/);

  const aiPage = readFileSync(resolve(import.meta.dirname, "../../dinar/src/pages/Ai.tsx"), "utf8");
  assert.match(aiPage, /افتح الصفقة \$\{inquiryId\.toLowerCase\(\)\}/);

  const inquiryTurn = readFileSync(resolve(import.meta.dirname, "../src/ai/inquiry-turn.ts"), "utf8");
  assert.match(inquiryTurn, /inquiryForParty\(input\.actorId, openById\[1\]!\.toLowerCase\(\)\)/);
});

test("shouldThrottlePush enforces per-recipient/category cap and expires cleanly", () => {
  resetPushThrottleForTests();
  const env = { PUSH_RATE_LIMIT_MAX: "3", PUSH_RATE_LIMIT_WINDOW_MS: "60000" } as NodeJS.ProcessEnv;
  const t0 = 1_000_000;

  assert.equal(shouldThrottlePush("u1", "DEALS", t0, env), false);
  assert.equal(shouldThrottlePush("u1", "DEALS", t0 + 1000, env), false);
  assert.equal(shouldThrottlePush("u1", "DEALS", t0 + 2000, env), false);
  assert.equal(shouldThrottlePush("u1", "DEALS", t0 + 3000, env), true);

  assert.equal(shouldThrottlePush("u2", "DEALS", t0 + 3000, env), false);
  assert.equal(shouldThrottlePush("u1", "BUYER_INTEREST", t0 + 3000, env), false);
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
