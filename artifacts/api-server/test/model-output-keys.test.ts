import { test } from "node:test";
import assert from "node:assert/strict";
import { undeclaredKeyNames } from "../src/ai/model-turn";

test("MT-01 undeclared key names are logged bounded and sanitized, never values", () => {
  assert.equal(undeclaredKeyNames({ keys: ["thoughts", "tool_name"] }), "thoughts,tool_name");
  assert.equal(undeclaredKeyNames({ keys: ["a-b<script>", "x".repeat(50), "c", "d", "e", "f"] }).split(",").length, 5);
  assert.equal(undeclaredKeyNames({ keys: ["a-b<script>"] }), "abscript");
  assert.equal(undeclaredKeyNames({}), "");
});

test("MT-02 only a scalar «version» key is dropped; any other undeclared key is still refused", async () => {
  const { withoutTolerated, ModelTurnOutput } = await import("../src/ai/model-turn");
  const base = { responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "مرحبا" };
  assert.equal(ModelTurnOutput.safeParse(withoutTolerated({ ...base, version: "1.0" })).success, true);
  assert.equal(ModelTurnOutput.safeParse(withoutTolerated({ ...base, version: 2 })).success, true);
  assert.equal(ModelTurnOutput.safeParse(withoutTolerated({ ...base, version: { execute: true } })).success, false);
  assert.equal(ModelTurnOutput.safeParse(withoutTolerated({ ...base, version: "1", execute: true })).success, false);
  assert.equal(ModelTurnOutput.safeParse(withoutTolerated({ ...base, Version: "1" })).success, false);
  assert.equal(ModelTurnOutput.safeParse(withoutTolerated({ ...base, entities: { item: "x", version: "1" } })).success, false);
});

test("MT-03 Workers AI calls carry a stable, user-free prefix-cache affinity key; other hosts none", async () => {
  const { cloudflarePrefixCacheHeaders } = await import("../src/ai/model-gateway");
  const cf = "https://api.cloudflare.com/client/v4/accounts/abc/ai/v1";
  const a = cloudflarePrefixCacheHeaders(cf, "@cf/google/gemma-4-26b-a4b-it");
  assert.match(a?.["x-session-affinity"] ?? "", /^dinar-[0-9a-f]{16}$/);
  assert.deepEqual(cloudflarePrefixCacheHeaders(cf, "@cf/google/gemma-4-26b-a4b-it"), a);
  assert.equal(cloudflarePrefixCacheHeaders("https://openrouter.ai/api/v1", "x"), undefined);
  assert.equal(cloudflarePrefixCacheHeaders(undefined, "x"), undefined);
});

test("MT-03b DINAR_AI_GATEWAY_ID routes only Cloudflare calls through the gateway, which keeps no text", async () => {
  const { cloudflareGatewayHeaders } = await import("../src/ai/model-gateway");
  const cf = "https://api.cloudflare.com/client/v4/accounts/abc/ai/v1";
  const env = { DINAR_AI_GATEWAY_ID: " jassim " } as NodeJS.ProcessEnv;
  assert.deepEqual(cloudflareGatewayHeaders(cf, env), { "cf-aig-gateway-id": "jassim", "cf-aig-collect-log-payload": "false", "cf-aig-skip-cache": "true" });
  assert.equal(cloudflareGatewayHeaders(cf, {} as NodeJS.ProcessEnv), undefined);
  assert.equal(cloudflareGatewayHeaders("https://openrouter.ai/api/v1", env), undefined);
  assert.throws(() => cloudflareGatewayHeaders(cf, { DINAR_AI_GATEWAY_ID: "my gateway" } as NodeJS.ProcessEnv), /./);
});

test("MT-04 an empty canonicalRequest is no request; the reply survives and nothing else is loosened", async () => {
  const { withoutEmptyRequest, ModelTurnOutput } = await import("../src/ai/model-turn");
  const base = { responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "أهلا، كيف أساعدك؟" };
  for (const canonicalRequest of ["", "   ", "-"]) {
    assert.equal(ModelTurnOutput.safeParse({ ...base, canonicalRequest }).success, false);
    const parsed = ModelTurnOutput.parse(withoutEmptyRequest({ ...base, canonicalRequest }));
    assert.equal(parsed.conversationalReply, base.conversationalReply);
    assert.equal("canonicalRequest" in parsed, false);
  }
  const real = { ...base, canonicalRequest: "ابحث عن جوال" };
  assert.equal(withoutEmptyRequest(real), real);
  assert.equal(ModelTurnOutput.safeParse(withoutEmptyRequest({ ...base, canonicalRequest: 5 })).success, false);
  assert.equal(ModelTurnOutput.safeParse(withoutEmptyRequest({ ...base, canonicalRequest: "ا".repeat(161) })).success, false);
  assert.equal(ModelTurnOutput.safeParse(withoutEmptyRequest({ ...base, canonicalRequest: "", conversationalReply: "" })).success, false);
  // The whole call, as in a real turn: the model's own answer is used, not a server substitute.
  const { interpretWithModel } = await import("../src/ai/model-turn");
  const turn = await interpretWithModel({
    providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fixture/empty-request" },
    proposeToolCall: async () => ({ id: "fixture", name: "dinarConversationTurn", arguments: JSON.stringify({ ...base, canonicalRequest: "" }) }),
  } as never, "كيف حالك؟", {});
  assert.equal(turn.ok, true);
});
