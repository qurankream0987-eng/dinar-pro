import assert from "node:assert/strict";
import { isSafeModelName } from "../src/lib/ai-spend";
import { isApprovedFreeOpenRouterModel } from "../src/ai/free-model-policy";

// MN-01: a Cloudflare Workers AI model id can be priced and looked up.
assert.equal(isSafeModelName("@cf/google/gemma-4-26b-a4b-it"), true);
assert.equal(isSafeModelName("OPENAI_COMPATIBLE"), true);
console.log("MN-01 ok");

// MN-02: unsafe names stay refused.
for (const bad of ["", "a b", "model;drop", "x".repeat(121), "@cf/x?y=1", "name\n"]) assert.equal(isSafeModelName(bad), false, bad);
console.log("MN-02 ok");

// MN-03: the OpenRouter free allowlist still requires the exact approved id.
assert.equal(isApprovedFreeOpenRouterModel("OPENROUTER", "@cf/google/gemma-4-26b-a4b-it", { DINAR_APPROVED_FREE_OPENROUTER_MODELS: "" }), false);
console.log("MN-03 ok");
