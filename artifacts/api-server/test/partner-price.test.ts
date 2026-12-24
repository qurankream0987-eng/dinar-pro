/** Migration 0131: the partner model has a price, so the spend guard keeps it. Local database only; no model call. */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { pool } from "@workspace/db";
import { applicablePrice, modelPricingAcceptable } from "../src/lib/ai-spend";
import { DEFAULT_AI_USAGE_POLICY } from "../src/lib/ai-usage-policy";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
after(() => pool.end());
const partner = { provider: "OPENAI_COMPATIBLE", model: "@cf/deepseek-ai/deepseek-v4.1-flash-1214" };

test("the partner model is accepted where a price is required; an unknown model still is not", async () => {
  const before = process.env.DINAR_AI_SPEND_REQUIRED;
  process.env.DINAR_AI_SPEND_REQUIRED = "true";
  try {
    const policy = { ...DEFAULT_AI_USAGE_POLICY, spend: { ...DEFAULT_AI_USAGE_POLICY.spend, unpricedModel: "REFUSE" as const } };
    assert.equal(await modelPricingAcceptable(policy, partner), true);
    assert.equal(await modelPricingAcceptable(policy, { ...partner, model: "@cf/unknown/model" }), false);
  } finally {
    if (before === undefined) delete process.env.DINAR_AI_SPEND_REQUIRED;
    else process.env.DINAR_AI_SPEND_REQUIRED = before;
  }
  const price = await applicablePrice(partner.provider, [partner.model], new Date());
  assert.deepEqual([price?.inputPerMillionMicros, price?.cachedInputPerMillionMicros, price?.outputPerMillionMicros, price?.currencyCode], [300_000, 6_000, 1_200_000, "USD"]);
});
