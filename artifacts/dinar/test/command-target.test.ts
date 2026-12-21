import { test } from "node:test";
import assert from "node:assert/strict";
import { commandTarget } from "../src/features/ai/command-target";

test("CT-01 a called-up surface stays in the open conversation, whatever it already holds", () => {
  assert.equal(commandTarget({ activeId: "conv-1" }), "CURRENT");
  assert.equal(commandTarget({ activeId: "conv-1", loadFailed: false }), "CURRENT");
});
test("CT-02 a new conversation only when none is open or the open one failed to load", () => {
  assert.equal(commandTarget({ activeId: null }), "NEW");
  assert.equal(commandTarget({ activeId: undefined }), "NEW");
  assert.equal(commandTarget({ activeId: "conv-1", loadFailed: true }), "NEW");
});
