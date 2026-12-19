/**
 * Spec §6 model registry fields (model-profiles.ts) and the pure slot choice used by model-tier.ts.
 * Pure: no provider, no model call, no network. All fields are operator declarations, never verified.
 *  - MR-01 the new optional fields parse; an old manifest without them still parses
 *  - MR-02 selectSlotForTask: declared capability only, benchmark then cost then slot order (primary keeps ties)
 *  - MR-03 selectModelTier consults profiles only with DINAR_AI_TIERING on, and only lifts DEFAULT_LIGHT
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveModelProfile, selectSlotForTask, type AIModelProfile, type SlotProfile } from "../src/ai/model-profiles";
import { selectModelTier } from "../src/ai/model-tier";

const capabilities = { toolCalling: true, structuredOutput: "TOOL_SCHEMA", imageInput: false, tokenStreaming: false, maxInputChars: 24000 } as const;
const declared = (id: string, extra: Partial<AIModelProfile> = {}): AIModelProfile =>
  ({ id, revision: 1, provider: "FAKE", model: id, capabilities, releaseId: "r1", verification: "DECLARED_NOT_LIVE_VERIFIED", ...extra });

test("MR-01 registry fields parse as declared-not-verified; manifests without them are unchanged", () => {
  const profile = {
    id: "gemma-4", revision: 1, provider: "FAKE", model: "gemma-4", capabilities,
    supportedLanguages: ["ar", "en"], audioInput: false, contextWindow: 128000,
    benchmarks: [{ task: "arabic-chat", score: 71, source: "operator note", date: "2026-12-01" }],
    costPer1kTokens: { input: 0.1, output: 0.2, currency: "USD" },
  };
  const env = { DINAR_AI_MODEL_PROFILES: JSON.stringify({ schemaVersion: 1, releaseId: "r1", profiles: [profile] }), DINAR_AI_PROFILE: "gemma-4" };
  const resolved = resolveModelProfile(env, "PRIMARY", { provider: "FAKE", requestedModel: "gemma-4" })!;
  assert.equal(resolved.verification, "DECLARED_NOT_LIVE_VERIFIED");
  assert.deepEqual(resolved.supportedLanguages, ["ar", "en"]);
  assert.equal(resolved.benchmarks?.[0].score, 71);
  const { supportedLanguages, audioInput, contextWindow, benchmarks, costPer1kTokens, ...old } = profile;
  const oldEnv = { DINAR_AI_MODEL_PROFILES: JSON.stringify({ schemaVersion: 1, releaseId: "r1", profiles: [old] }), DINAR_AI_PROFILE: "gemma-4" };
  assert.equal(resolveModelProfile(oldEnv, "PRIMARY", { provider: "FAKE", requestedModel: "gemma-4" })!.supportedLanguages, undefined);
  const bad = { DINAR_AI_MODEL_PROFILES: JSON.stringify({ schemaVersion: 1, releaseId: "r1", profiles: [{ ...profile, benchmarks: [{ task: "x", score: 400, source: "s", date: "2026-12-01" }] }] }), DINAR_AI_PROFILE: "gemma-4" };
  assert.throws(() => resolveModelProfile(bad, "PRIMARY", { provider: "FAKE", requestedModel: "gemma-4" }));
});

test("MR-02 selectSlotForTask uses declared capabilities only; the primary keeps every tie", () => {
  const slots: SlotProfile[] = [
    { slot: "PRIMARY", profile: declared("gemma-4", { supportedLanguages: ["ar", "en"], contextWindow: 128000, costPer1kTokens: { input: 0.1, output: 0.2, currency: "USD" } }) },
    { slot: "HEAVY", profile: declared("heavy", { supportedLanguages: ["ar"], audioInput: true, contextWindow: 1000000, benchmarks: [{ task: "analysis", score: 90, source: "s", date: "2026-12-01" }] }) },
    { slot: "FALLBACK", profile: declared("fallback") },
  ];
  assert.equal(selectSlotForTask({ language: "ar" }, slots)?.slot, "PRIMARY");
  assert.equal(selectSlotForTask({}, slots)?.slot, "PRIMARY");
  assert.equal(selectSlotForTask({ needsAudio: true }, slots)?.slot, "HEAVY");
  assert.equal(selectSlotForTask({ minContextWindow: 500000 }, slots)?.slot, "HEAVY");
  const analysis = selectSlotForTask({ task: "analysis" }, slots)!;
  assert.deepEqual(analysis, { slot: "HEAVY", profileId: "heavy", benchmarkScore: 90, basis: "DECLARED_NOT_LIVE_VERIFIED" });
  // An undeclared capability is absent, never assumed.
  assert.equal(selectSlotForTask({ language: "fr" }, slots), undefined);
  assert.equal(selectSlotForTask({ maxCostPer1kInput: 0.05 }, slots), undefined);
  assert.equal(selectSlotForTask({ language: "ar" }, []), undefined);
});

test("MR-03 the tier consults profiles only with tiering on, and only lifts a default LIGHT turn", () => {
  const slotProfiles: SlotProfile[] = [
    { slot: "PRIMARY", profile: declared("gemma-4", { supportedLanguages: ["ar"] }) },
    { slot: "HEAVY", profile: declared("heavy", { supportedLanguages: ["ar"], audioInput: true }) },
  ];
  const off = selectModelTier("مرحبا كيف حالك", {}, { slotProfiles, taskCriteria: { needsAudio: true } });
  assert.deepEqual(off, { tier: "LIGHT", reason: "TIERING_OFF" });
  const on = { DINAR_AI_TIERING: "on" };
  assert.deepEqual(selectModelTier("مرحبا كيف حالك", on), { tier: "LIGHT", reason: "DEFAULT_LIGHT" });
  assert.deepEqual(selectModelTier("مرحبا كيف حالك", on, { slotProfiles, taskCriteria: { language: "ar" } }), { tier: "LIGHT", reason: "DEFAULT_LIGHT" });
  assert.deepEqual(selectModelTier("مرحبا كيف حالك", on, { slotProfiles, taskCriteria: { needsAudio: true } }), { tier: "HEAVY", reason: "PROFILE_CAPABILITY" });
  assert.deepEqual(selectModelTier("مرحبا كيف حالك", on, { requestedEffort: "low", slotProfiles, taskCriteria: { needsAudio: true } }), { tier: "LIGHT", reason: "USER_PREFERENCE" });
});
