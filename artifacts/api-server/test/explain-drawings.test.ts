// The drawing instruction reaches a written turn only with DINAR_EXPLAIN_DRAWINGS=true.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { DRAWING_INSTRUCTION, RICH_ANSWER_INSTRUCTION } from "../src/ai/explain-drawings";
import { withSpokenTurn } from "../src/ai/conversation-guidance";
import { modelMessagesFor } from "../src/ai/model-turn";

const before = process.env.DINAR_EXPLAIN_DRAWINGS;
afterEach(() => { if (before === undefined) delete process.env.DINAR_EXPLAIN_DRAWINGS; else process.env.DINAR_EXPLAIN_DRAWINGS = before; });
const told = () => JSON.stringify(modelMessagesFor("اشرح لي دورة الماء", {} as any)).includes("dinar-drawing");

test("ED-01 off by default, on by the switch, never for a spoken turn", () => {
  delete process.env.DINAR_EXPLAIN_DRAWINGS;
  assert.equal(told(), false);
  process.env.DINAR_EXPLAIN_DRAWINGS = "true";
  assert.equal(told(), true);
  assert.equal(withSpokenTurn(true, told), false);
  assert.ok(DRAWING_INSTRUCTION.length < 1_700, "every written turn pays for it");
});

test("RA-01 formulas and the bundle card: off by default, on by the switch, never for a spoken turn", () => {
  const rich = () => JSON.stringify(modelMessagesFor("كم نصف ثلاثة أرباع؟", {} as any)).includes("dinar-bundle");
  assert.equal(rich(), false);
  process.env.DINAR_RICH_ANSWERS = "true";
  try {
    assert.equal(rich(), true);
    assert.equal(withSpokenTurn(true, rich), false);
  } finally { delete process.env.DINAR_RICH_ANSWERS; }
  assert.ok(RICH_ANSWER_INSTRUCTION.length < 1_500, "every written turn pays for it");
});

test("AF-01 the question form: off by default, on by the switch, never for a spoken turn", () => {
  const form = () => JSON.stringify(modelMessagesFor("بدي هدية لأمي", {} as any)).includes("dinar-form");
  assert.equal(form(), false);
  process.env.DINAR_ANSWER_FORM = "true";
  try {
    assert.equal(form(), true);
    assert.equal(withSpokenTurn(true, form), false);
  } finally { delete process.env.DINAR_ANSWER_FORM; }
});
