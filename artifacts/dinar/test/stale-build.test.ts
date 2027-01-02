import assert from "node:assert/strict";
import test from "node:test";
import { isMissingBuiltFile, reloadForNewBuild } from "../src/lib/stale-build";

const env = (over: { online?: boolean; now?: number } = {}, kept = new Map<string, string>()) => {
  const state = { reloads: 0, kept };
  return { state, env: { online: true, now: 1_000_000, ...over, storage: { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) }, reload: () => void (state.reloads += 1) } };
};
const gone = new TypeError("Failed to fetch dynamically imported module: https://x.test/assets/ConversationContent-abc.js");

test("each browser's words for a missing built file are recognised, ordinary errors are not", () => {
  for (const text of [gone.message, "error loading dynamically imported module: /a.js", "Importing a module script failed.", "Unable to preload CSS for /assets/a.css"]) assert.ok(isMissingBuiltFile(new TypeError(text)), text);
  assert.ok(!isMissingBuiltFile(new TypeError("Cannot read properties of null (reading 'user')")));
});

test("one reload, never a loop, never offline, never for an ordinary error", () => {
  const first = env();
  assert.equal(reloadForNewBuild(gone, first.env), true);
  assert.equal(reloadForNewBuild(gone, { ...first.env, now: 1_030_000 }), false);
  assert.equal(first.state.reloads, 1);
  assert.equal(reloadForNewBuild(gone, { ...first.env, now: 1_070_000 }), true, "a later release may reload again");
  const offline = env({ online: false });
  assert.equal(reloadForNewBuild(gone, offline.env), false);
  assert.equal(reloadForNewBuild(new Error("boom"), env().env), false);
});
