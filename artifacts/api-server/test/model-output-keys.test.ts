import { test } from "node:test";
import assert from "node:assert/strict";
import { undeclaredKeyNames } from "../src/ai/model-turn";

test("MT-01 undeclared key names are logged bounded and sanitized, never values", () => {
  assert.equal(undeclaredKeyNames({ keys: ["thoughts", "tool_name"] }), "thoughts,tool_name");
  assert.equal(undeclaredKeyNames({ keys: ["a-b<script>", "x".repeat(50), "c", "d", "e", "f"] }).split(",").length, 5);
  assert.equal(undeclaredKeyNames({ keys: ["a-b<script>"] }), "abscript");
  assert.equal(undeclaredKeyNames({}), "");
});
