/** Owner 2026-12-30: approved chat allowances (guest unchanged) and DeepSeek as the written-answer primary. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { pool } from "@workspace/db";
import { DEFAULT_COMMERCIAL_POLICY } from "../src/lib/commercial-policy";
import { AiUsagePolicySchema } from "../src/lib/ai-usage-policy";
import { withApprovedChatAllowances, TOKENS_PER_MESSAGE } from "../src/lib/approved-chat-allowances";
import { writtenFirstWordMs, FIRST_WORD_MS, WRITTEN_FIRST_WORD_MS } from "../src/ai/fast-call";

after(() => pool.end());

const base = DEFAULT_COMMERCIAL_POLICY.aiUsage;
const daily = { ...base, tierPeriods: { FREE: { kind: "CALENDAR_DAY" as const, timeZone: "UTC" } }, period: { kind: "CALENDAR_MONTH" as const, timeZone: "UTC" } };

test("free gets 50 a day, Go and Pro 30 days of 120 and 300 when they count per month; the guest is untouched", () => {
  const next = withApprovedChatAllowances(daily);
  assert.equal(next.tiers.FREE.requests.TEXT_REQUEST, Math.max(base.tiers.FREE.requests.TEXT_REQUEST, 50));
  assert.equal(next.tiers.BUSINESS_GO.requests.TEXT_REQUEST, Math.max(base.tiers.BUSINESS_GO.requests.TEXT_REQUEST, 3600));
  assert.equal(next.tiers.BUSINESS_PRO.requests.TEXT_REQUEST, Math.max(base.tiers.BUSINESS_PRO.requests.TEXT_REQUEST, 9000));
  assert.equal(next.tiers.BUSINESS_PRO.tokens, Math.max(base.tiers.BUSINESS_PRO.tokens, 9000 * TOKENS_PER_MESSAGE));
  assert.deepEqual(next.tiers.GUEST, base.tiers.GUEST);
  assert.deepEqual(next.tiers.FREE.requests.MARKETING_GENERATION, base.tiers.FREE.requests.MARKETING_GENERATION);
  assert.ok(AiUsagePolicySchema.safeParse(next).success, "still a valid policy");
});

test("only raises, and a second run changes nothing", () => {
  const high = { ...daily, tiers: { ...daily.tiers, FREE: { ...daily.tiers.FREE, requests: { ...daily.tiers.FREE.requests, TEXT_REQUEST: 999 }, tokens: 999_000_000 } } };
  assert.equal(withApprovedChatAllowances(high).tiers.FREE.requests.TEXT_REQUEST, 999);
  const once = withApprovedChatAllowances(daily);
  assert.equal(withApprovedChatAllowances(once), once);
});

test("DeepSeek gets the longer first-word wait; other models keep four seconds", () => {
  assert.equal(writtenFirstWordMs("@cf/deepseek-ai/deepseek-v4.1-flash-1214"), FIRST_WORD_MS);
  assert.equal(writtenFirstWordMs("@cf/google/gemma-4-26b-a4b-it"), WRITTEN_FIRST_WORD_MS);
});
