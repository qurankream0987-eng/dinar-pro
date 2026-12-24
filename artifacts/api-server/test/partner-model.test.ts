/** DINAR_AI_PARTNER_MODEL: two models share the work and back each other up (scripted gateways; no network). */
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { AIProviderError, createConversationModelGateway, resetProviderBreakers } from "../src/ai/model-gateway";
import { gatewayForTier, selectModelTier } from "../src/ai/model-tier";
import { interpretWithModel, MODEL_TOOL } from "../src/ai/model-turn";

const GEMMA = "@cf/google/gemma-4-26b-a4b-it";
const DEEPSEEK = "@cf/deepseek-ai/deepseek-v4.1-flash-1214";
const base = {
  NODE_ENV: "production", DINAR_AI_PROVIDER: "OPENAI_COMPATIBLE", DINAR_AI_MODEL: GEMMA, DINAR_AI_API_KEY: "test-only",
  DINAR_AI_BASE_URL: "https://api.cloudflare.com/client/v4/accounts/abc/ai/v1", DINAR_AI_ALLOW_NON_GEMMA: "true",
} as NodeJS.ProcessEnv;
const partnered = { ...base, DINAR_AI_PARTNER_MODEL: DEEPSEEK };
const name = (gateway: any) => gateway?.providerInfo?.requestedModel;
afterEach(() => { delete process.env.DINAR_AI_PARTNER_MODEL; resetProviderBreakers(); });

test("off: one model, as before", async () => {
  const gateway = await createConversationModelGateway(base);
  assert.deepEqual([name(gateway), name(gateway.heavy), name(gateway.fallback)], [GEMMA, undefined, undefined]);
});

test("each model backs up the other, without a loop", async () => {
  const gateway = await createConversationModelGateway(partnered);
  assert.deepEqual([name(gateway), name(gateway.fallback), name(gateway.fallback?.fallback)], [GEMMA, DEEPSEEK, undefined]);
  assert.deepEqual([name(gateway.heavy), name(gateway.heavy?.fallback), name(gateway.heavy?.fallback?.fallback)], [DEEPSEEK, GEMMA, undefined]);
  assert.equal(name(gatewayForTier(gateway, "LIGHT").gateway), GEMMA);
  assert.equal(name(gatewayForTier(gateway, "HEAVY").gateway), DEEPSEEK);
});

test("a model of another family still needs the owner's permission", async () => {
  await assert.rejects(createConversationModelGateway({ ...partnered, DINAR_AI_ALLOW_NON_GEMMA: undefined }), /DINAR_AI_ALLOW_NON_GEMMA/);
});

test("calculation and logic go to the partner; everyday talk, shopping and decisions stay", () => {
  const env = { DINAR_AI_TIERING: "on", DINAR_AI_PARTNER_MODEL: DEEPSEEK } as NodeJS.ProcessEnv;
  const tier = (message: string, scope = env) => selectModelTier(message, scope).tier;
  for (const hard of [
    "حنفية بتعبي الخزان بـ6 ساعات وحنفية ثانية بـ4 ساعات، وفي تسريب بيفضي الخزان بـ12 ساعة. بكم ساعة بيتعبى؟",
    "دفعت 240 دينار بعد خصمين ورا بعض: 20% وبعده 25%. كم كان السعر الأصلي؟",
    "حل هذا اللغز", "حل المعادلة س + 3 = 7", "قارن بين الآيفون والسامسونج",
  ]) assert.equal(tier(hard), "HEAVY", hard);
  for (const easy of ["كيف حالك", "شو الفرق بين الضمان والاسترجاع؟", "بدي جوال تحت 200 دينار", "كم سعر آيفون 15؟", "موافق"])
    assert.equal(tier(easy), "LIGHT", easy);
  assert.equal(tier("حل هذا اللغز", { DINAR_AI_TIERING: "on" } as NodeJS.ProcessEnv), "LIGHT");
});

test("a failed model is not asked twice: its partner answers, and the log can name it", async () => {
  process.env.DINAR_AI_PARTNER_MODEL = DEEPSEEK;
  const asked: string[] = [];
  const gateway = (model: string, fails: boolean, fallback?: any): any => ({
    providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: model }, ...(fallback ? { fallback } : {}),
    proposeToolCall: async (_messages: any, _tools: any, options: any) => {
      asked.push(`${model}:${options.firstWordMs ?? "-"}`);
      if (fails) throw new AIProviderError("OPENAI_COMPATIBLE", "UNAVAILABLE", model);
      return { name: MODEL_TOOL.name, provider: "OPENAI_COMPATIBLE", requestedModel: model, actualModel: model,
        arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", conversationalReply: "أهلًا", confidence: 0.9 }) };
    },
  });
  const result = await interpretWithModel(gateway(GEMMA, true, gateway(DEEPSEEK, false)), "مرحبا", {} as any);
  assert.equal(result.ok, true);
  assert.deepEqual(asked, [`${GEMMA}:8000`, `${DEEPSEEK}:-`]);
  assert.equal(result.modelCall.actualModel, DEEPSEEK);
});
