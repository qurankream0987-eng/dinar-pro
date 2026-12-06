/**
 * G-04 — Gemma 4 via OpenRouter with no silent substitution. Configuration only: no network call,
 * no spend. Proves: staging/production never fall back to a default (Groq) model; every slot must
 * be Gemma 4 unless the owner allows another family; the exact production OpenRouter route
 * resolves; production AI is per-market owner approval.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveAIProviderConfiguration, resolveAIModelRuntimeConfiguration } from "../src/ai/model-gateway";
import { productionAiApprovedFor, marketProviderKey } from "../src/lib/market-capability-registry";

const prodGemma = (extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  NODE_ENV: "production",
  DINAR_AI_PROVIDER: "OPENAI_COMPATIBLE",
  DINAR_AI_BASE_URL: "https://openrouter.ai/api/v1",
  DINAR_AI_MODEL: "google/gemma-4-31b-it",
  DINAR_AI_PROVIDER_ORDER: "deepinfra/fp8",
  DINAR_AI_DATA_COLLECTION: "deny",
  DINAR_AI_ZDR: "true",
  DINAR_AI_REQUIRE_PARAMETERS: "true",
  ...extra,
});

test("G04-1 production with no provider never resolves to Groq", () => {
  assert.throws(() => resolveAIProviderConfiguration({ NODE_ENV: "production" }), /must be set explicitly/);
  assert.throws(() => resolveAIProviderConfiguration({ NODE_ENV: "development", RAILWAY_ENVIRONMENT: "staging" }), /must be set explicitly/);
  // Development keeps its default.
  assert.equal(resolveAIProviderConfiguration({ NODE_ENV: "development" }).provider, "GROQ");
});

test("G04-2 the exact Gemma 4 OpenRouter production route resolves with ZDR and data-collection deny", () => {
  const c = resolveAIProviderConfiguration(prodGemma());
  assert.equal(c.provider, "OPENAI_COMPATIBLE");
  assert.equal(c.requestedModel, "google/gemma-4-31b-it");
  assert.equal(c.baseURL, "https://openrouter.ai/api/v1");
  assert.deepEqual(c.openRouterRouting, { order: ["deepinfra/fp8"], requireParameters: true, dataCollection: "deny", zdr: true });
});

test("G04-3 non-Gemma models are refused in production on every slot unless the owner allows them", () => {
  assert.throws(() => resolveAIProviderConfiguration(prodGemma({ DINAR_AI_PROVIDER: "GROQ", DINAR_AI_MODEL: "openai/gpt-oss-120b" })), /Gemma 4/);
  assert.throws(() => resolveAIProviderConfiguration(prodGemma({ DINAR_AI_MODEL: "meta-llama/llama-4" })), /Gemma 4/);
  assert.throws(
    () => resolveAIModelRuntimeConfiguration(prodGemma({ DINAR_AI_FALLBACK_PROVIDER: "GROQ", DINAR_AI_FALLBACK_MODEL: "openai/gpt-oss-120b" })),
    /FALLBACK model must be a Google Gemma 4/,
  );
  // A same-family fallback on another pinned provider is accepted.
  const runtime = resolveAIModelRuntimeConfiguration(prodGemma({
    DINAR_AI_FALLBACK_PROVIDER: "OPENAI_COMPATIBLE", DINAR_AI_FALLBACK_BASE_URL: "https://openrouter.ai/api/v1",
    DINAR_AI_FALLBACK_MODEL: "google/gemma-4-26b-a4b-it", DINAR_AI_FALLBACK_PROVIDER_ORDER: "deepinfra/fp8",
    DINAR_AI_FALLBACK_DATA_COLLECTION: "deny", DINAR_AI_FALLBACK_ZDR: "true", DINAR_AI_FALLBACK_REQUIRE_PARAMETERS: "true",
  }));
  assert.equal(runtime.fallback?.requestedModel, "google/gemma-4-26b-a4b-it");
  // Explicit owner override is the only way out of the family guard.
  assert.equal(resolveAIProviderConfiguration(prodGemma({ DINAR_AI_MODEL: "meta-llama/llama-4", DINAR_AI_ALLOW_NON_GEMMA: "true" })).requestedModel, "meta-llama/llama-4");
});

test("G04-4 the :free Gemma route stays refused in production (privacy safeguard unchanged)", () => {
  assert.throws(() => resolveAIProviderConfiguration(prodGemma({ DINAR_AI_MODEL: "google/gemma-4-31b-it:free" })), /non-free|Gemma 4/);
  assert.throws(() => resolveAIProviderConfiguration(prodGemma({ DINAR_AI_ZDR: "" })), /ZDR=true/);
});

test("G04-5 production AI is enabled only for owner-approved markets", () => {
  const saved = { ...process.env };
  try {
    delete process.env.DINAR_AI_PRODUCTION_APPROVED;
    delete process.env.DINAR_AI_PRODUCTION_MARKETS;
    assert.equal(marketProviderKey("JO", "AI_TEXT", "production"), undefined);
    process.env.DINAR_AI_PRODUCTION_APPROVED = "true";
    process.env.DINAR_AI_PRODUCTION_MARKETS = "JO, kw";
    assert.equal(marketProviderKey("JO", "AI_TEXT", "production"), "configured-production-ai");
    assert.equal(marketProviderKey("KW", "AI_TEXT", "production"), "configured-production-ai");
    assert.equal(marketProviderKey("SA", "AI_TEXT", "production"), undefined);
    assert.equal(productionAiApprovedFor("JO", { DINAR_AI_PRODUCTION_MARKETS: "JO" }), false);
  } finally {
    process.env = saved;
  }
});
