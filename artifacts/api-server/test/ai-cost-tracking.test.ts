/**
 * Cost PR-1 / PR-2.
 *   PR-1: the provider's cached-input count is read in both shapes (OpenAI `prompt_tokens_details`
 *         and DeepSeek `prompt_cache_hit_tokens`), clamped to the prompt, and the static prompt
 *         prefix has a stable hash that does not move with the user's message.
 *   PR-2: the owner's cost dashboard is admin-only, read-only, masks owners, never returns text,
 *         and aggregates cost per tier, feature, model, failure and cache ratio from ai_cost_events.
 * No provider is called: every cost row here is inserted directly into a disposable database,
 * under a test-only currency (XTS) and a past window so no other suite's rows are counted.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { aiCostEvents, aiSpendHolds, aiUsageReservations, db, users } from "@workspace/db";
import app from "../src/app";
import { providerCachedInputTokens } from "../src/ai/model-gateway";
import { staticPromptPrefixHash } from "../src/ai/model-turn";
import { aiCostDashboard, costDashboardWindow, maskOwnerKey } from "../src/lib/ai-cost-dashboard";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_CLOSURE_ACCEPTANCE");

const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ipSequence = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(method !== "GET" ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      "X-Forwarded-For": `198.41.${Math.floor(ipSequence / 250)}.${(ipSequence++ % 250) + 1}`,
    },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try {
    data = raw ? JSON.parse(raw) : undefined;
  } catch {
    data = undefined;
  }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 51_560_000 + ((Date.now() + process.pid) % 90_000);
let phoneOffset = 0;
async function register(label: string) {
  const phoneNumber = String(phoneBase + 3 * phoneOffset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `CostDash-${randomUUID().slice(0, 12)}!`;
  const registered = await request("/auth/register", "POST", {
    displayName: `DINAR cost ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken,
  });
  assert.equal(registered.status, 201, registered.raw);
  return { id: registered.data.user.id as string, cookie: registered.cookie };
}

await test("PR1-1 cached input is read from the OpenAI and DeepSeek usage shapes, clamped to the prompt", () => {
  assert.equal(providerCachedInputTokens({ prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 640 } }), 640);
  assert.equal(providerCachedInputTokens({ prompt_tokens: 1000, prompt_cache_hit_tokens: 896, prompt_cache_miss_tokens: 104 }), 896, "DeepSeek reports hits in prompt_cache_hit_tokens");
  assert.equal(providerCachedInputTokens({ prompt_tokens: 100, prompt_cache_hit_tokens: 500 }), 100, "never more cached than the prompt");
  assert.equal(providerCachedInputTokens({ prompt_tokens: 100, prompt_cache_hit_tokens: -5 }), 0);
  assert.equal(providerCachedInputTokens({ prompt_tokens: 100, prompt_cache_hit_tokens: 1.5 }), undefined, "a non-integer count is ignored, not guessed");
  assert.equal(providerCachedInputTokens({ prompt_tokens: 100 }), undefined);
  assert.equal(providerCachedInputTokens(undefined), undefined);
  assert.equal(providerCachedInputTokens({ prompt_tokens: 100, prompt_tokens_details: null }), undefined);
});

await test("PR1-2 the static prompt prefix hash is stable across user messages and changes with the prefix", () => {
  const system = { role: "system", content: "أنت جاسم، مساعد دينار." } as const;
  const a = staticPromptPrefixHash([system, { role: "user", content: "أبغى جوال" }] as any);
  const b = staticPromptPrefixHash([system, { role: "user", content: "سعر الذهب اليوم؟" }] as any);
  const c = staticPromptPrefixHash([{ role: "system", content: "نص مختلف" }, { role: "user", content: "أبغى جوال" }] as any);
  assert.ok(a && /^[0-9a-f]+$/.test(a), "a hex hash, never the prompt text");
  assert.equal(a, b);
  assert.notEqual(a, c);
});

// ─── Dashboard fixtures: one past day, test-only currency ─────────────────────
const CURRENCY = "XTS";
const DAY = new Date("2026-11-03T00:00:00.000Z");
const at = (minutes: number) => new Date(DAY.getTime() + minutes * 60_000);
const window = { from: DAY.toISOString(), to: new Date(DAY.getTime() + 86_400_000).toISOString(), currency: CURRENCY };

async function reservation(ownerKey: string, planTier: string, resource: string, outcome: string) {
  const id = randomUUID();
  await db.insert(aiUsageReservations).values({
    id, ownerKey, resource, planTier, entitlementSource: planTier === "GUEST" ? "GUEST" : "DEFAULT_FREE", policyVersion: 1,
    periodStart: DAY, periodEnd: at(1440), globalPeriodStart: DAY, globalGuarded: false, idempotencyKey: `cost-dash-${id}`,
    status: "SETTLED", outcome, settledAt: at(5), reservedRequests: 1, reservedTokens: 1000, expiresAt: at(30), createdAt: at(1),
  });
  return id;
}
async function call(reservationId: string, ownerKey: string, purpose: string, index: number, values: Partial<typeof aiCostEvents.$inferInsert>) {
  let [hold] = await db.select().from(aiSpendHolds).where(eq(aiSpendHolds.usageReservationId, reservationId));
  if (!hold) {
    [hold] = await db.insert(aiSpendHolds).values({
      id: randomUUID(), usageReservationId: reservationId, ownerKey, purpose, currencyCode: CURRENCY, reservedMicros: 10_000, scopes: [], status: "SETTLED", enforced: false, expiresAt: at(30), settledAt: at(5), createdAt: at(1),
    }).returning();
  }
  await db.insert(aiCostEvents).values({
    id: randomUUID(), holdId: hold!.id, usageReservationId: reservationId, ownerKey, purpose, callIndex: index, callKind: "PRIMARY", callOutcome: "SUCCESS",
    provider: "DEEPSEEK", model: "deepseek-chat", usageSource: "PROVIDER_REPORTED", currencyCode: CURRENCY, budgetChargedMicros: 0, costStatus: "ESTIMATED", createdAt: at(2 + index), ...values,
  });
}

const GUEST_KEY = `guest:cost-dash-${randomUUID()}`;
const FREE_KEY = `user:cost-dash-${randomUUID()}`;
await test("setup: two owners, three requests, five provider calls (one failed, one fallback, one unpriced)", async () => {
  const guestText = await reservation(GUEST_KEY, "GUEST", "TEXT_REQUEST", "SUCCESS");
  const freeText = await reservation(FREE_KEY, "FREE", "TEXT_REQUEST", "SUCCESS");
  const freeFailed = await reservation(FREE_KEY, "FREE", "TEXT_REQUEST", "TIMEOUT");
  // guest: 1000 input of which 800 cached, $0.001
  await call(guestText, GUEST_KEY, "CONVERSATION_TURN", 0, { inputTokens: 1000, cachedInputTokens: 800, outputTokens: 100, estimatedCostMicros: 1_000 });
  // free: primary $0.002 (FINAL replaces the estimate), then a fallback $0.003
  await call(freeText, FREE_KEY, "CONVERSATION_TURN", 0, { inputTokens: 2000, cachedInputTokens: 1000, outputTokens: 200, estimatedCostMicros: 9_999, finalCostMicros: 2_000, costStatus: "FINAL" });
  await call(freeText, FREE_KEY, "CONVERSATION_TURN", 1, { callKind: "RETRY", model: "deepseek-reasoner", inputTokens: 1000, outputTokens: 100, estimatedCostMicros: 3_000 });
  // free: a timed-out call that still cost $0.004, and an unpriced call
  await call(freeFailed, FREE_KEY, "LISTING_DRAFT", 0, { callOutcome: "TIMEOUT", inputTokens: 1000, estimatedCostMicros: 4_000 });
  await call(freeFailed, FREE_KEY, "LISTING_DRAFT", 1, { callOutcome: "FAILED", costStatus: "UNPRICED", estimatedCostMicros: null });
});

await test("PR2-1 totals, per-tier, per-feature, per-model, failures and cache ratio come from cost events", async () => {
  const report = await aiCostDashboard(costDashboardWindow(window));
  assert.equal(report.window.currencyCode, CURRENCY);
  assert.deepEqual(
    { calls: report.totals.calls, cost: report.totals.cost, users: report.totals.users, requests: report.totals.requests, unpriced: report.totals.unpricedCalls },
    { calls: 5, cost: 0.01, users: 2, requests: 3, unpriced: 1 },
  );
  assert.equal(report.totals.costPerUser, 0.005);
  assert.equal(report.totals.cacheHitRatio, 0.36, "1800 cached of 5000 input tokens");

  const tier = Object.fromEntries(report.byTier.map((row) => [row.tier, row]));
  assert.equal(tier.GUEST!.cost, 0.001);
  assert.equal(tier.GUEST!.costPerMessage, 0.001);
  assert.equal(tier.FREE!.cost, 0.009);
  assert.equal(tier.FREE!.messages, 2);
  assert.equal(tier.FREE!.costPerMessage, 0.0045);

  const feature = Object.fromEntries(report.byFeature.map((row) => [row.feature, row]));
  assert.equal(feature.CONVERSATION_TURN!.cost, 0.006);
  assert.equal(feature.CONVERSATION_TURN!.successfulTasks, 2);
  assert.equal(feature.CONVERSATION_TURN!.costPerSuccessfulTask, 0.003);
  assert.equal(feature.LISTING_DRAFT!.share, 0.4);
  assert.equal(feature.LISTING_DRAFT!.costPerSuccessfulTask, null, "no success → no per-task price, not a division by zero");

  const chat = report.byModel.find((row) => row.model === "deepseek-chat")!;
  assert.equal(chat.cacheHitRatio, 0.45, "1800 cached of 4000");
  assert.equal(report.byModel.find((row) => row.model === "deepseek-reasoner")!.fallbackOrCorrectionCalls, 1);

  assert.equal(report.failures.cost, 0.004);
  assert.equal(report.failures.share, 0.4);
  assert.deepEqual(report.failures.byOutcome.map((row) => row.outcome).sort(), ["FAILED", "TIMEOUT"]);

  assert.deepEqual(report.topUsers.map((row) => row.owner), [maskOwnerKey(FREE_KEY), maskOwnerKey(GUEST_KEY)]);
});

await test("PR2-2 window validation: default month, bounded span, reversed or oversized windows are 400", () => {
  const now = new Date("2026-12-20T12:00:00Z");
  const fallback = costDashboardWindow({}, now);
  assert.equal(fallback.from.toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(fallback.currencyCode, "USD");
  assert.equal(costDashboardWindow({ currency: "usd; drop" }, now).currencyCode, "USD", "a malformed currency falls back, never reaches SQL as text");
  assert.throws(() => costDashboardWindow({ from: "2026-12-10", to: "2026-12-01" }, now), (error: any) => error.status === 400 && error.code === "INVALID_WINDOW");
  assert.throws(() => costDashboardWindow({ from: "2026-01-01", to: "2026-12-01" }, now), (error: any) => error.status === 400);
});

await test("PR2-3 the dashboard route is admin-only, uncached, masked and carries no conversation text", async () => {
  const query = `?from=${encodeURIComponent(window.from)}&to=${encodeURIComponent(window.to)}&currency=${CURRENCY}`;
  assert.equal((await request(`/admin/ai/cost-dashboard${query}`)).status, 401);
  const member = await register("member");
  assert.equal((await request(`/admin/ai/cost-dashboard${query}`, "GET", undefined, member.cookie)).status, 403);
  const admin = await register("admin");
  await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin.id));
  const response = await fetch(`${base}/admin/ai/cost-dashboard${query}`, { headers: { Cookie: admin.cookie, "X-Forwarded-For": "198.41.250.1" } });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  const raw = await response.text();
  const body = JSON.parse(raw);
  assert.equal(body.totals.calls, 5);
  assert.ok(!raw.includes(FREE_KEY) && !raw.includes(GUEST_KEY), "owner keys are masked");
  assert.ok(!/"(content|prompt|reply|text|message)"/.test(raw), "no conversation text or prompt fields");
  assert.equal((await request(`/admin/ai/cost-dashboard?from=2026-12-10&to=2026-12-01`, "GET", undefined, admin.cookie)).status, 400);
});

server.close();
const { pool } = await import("@workspace/db");
await pool.end();
