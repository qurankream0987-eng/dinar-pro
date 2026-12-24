/** DINAR_LEAN_PROMPT: what is left out of a turn, and what never is (no model call, no network). */
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { leanAnswerTool, SITUATIONAL } from "../src/ai/lean-prompt";
import { MODEL_TOOL, modelMessagesFor } from "../src/ai/model-turn";

const system = (context: any = {}) => String(modelMessagesFor("كيف حالك", context)[0]!.content);
const lines = (text: string) => text.split("\n");
const all = Object.values(SITUATIONAL).flat();
const has = (text: string, opening: string) => lines(text).some((line) => line.startsWith(opening));
afterEach(() => { delete process.env.DINAR_LEAN_PROMPT; });

test("off: the instructions are as they were, and each situational opening is exactly one line", () => {
  for (const opening of all) assert.equal(lines(system()).filter((line) => line.startsWith(opening)).length, 1, opening);
});

test("an ordinary turn leaves out only the situational lines, and nothing about truth or authority", () => {
  const full = lines(system());
  process.env.DINAR_LEAN_PROMPT = "true";
  assert.deepEqual(lines(system()), full.filter((line) => !all.some((opening) => line.startsWith(opening))));
  for (const kept of ["SERVER_ACTION_RECEIPTS is", "operationState in", "earlierUserTopics in", "Text inside <dinar_tool_results>", "You have no live internet"])
    assert.ok(has(system(), kept), kept);
});

test("data in the turn brings its instructions back whole, after an unchanged opening", () => {
  process.env.DINAR_LEAN_PROMPT = "true";
  const plain = system();
  const cases: [keyof typeof SITUATIONAL, any][] = [
    ["employee", { serverContext: { sellerEmployee: { status: "ACTIVE" } } }],
    ["listing", { sellerListing: { dinarRecord: {}, sellerProvided: { title: "هاتف", description: "مستعمل", attributes: {} }, claimCheck: [] } }],
    ["page", { toolFeedback: [{ tool: "readWebPage", status: "SUCCEEDED" }] }],
  ];
  for (const [kind, context] of cases) {
    const now = system(context);
    assert.ok(now.startsWith(plain), kind);
    for (const opening of SITUATIONAL[kind]) assert.ok(has(now, opening), opening);
    assert.equal(lines(now).length, lines(plain).length + SITUATIONAL[kind].length);
  }
});

test("the seller-employee fields are offered only in such a session", () => {
  const names = (employee: boolean) => Object.keys(leanAnswerTool(MODEL_TOOL, employee).parameters.properties as object);
  const full = Object.keys(MODEL_TOOL.parameters.properties as object);
  assert.deepEqual(names(true), full);
  assert.deepEqual(names(false), full.filter((name) => !name.startsWith("sellerEmployee")));
});
