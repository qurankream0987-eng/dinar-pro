// The drawing instruction reaches a written turn only with DINAR_EXPLAIN_DRAWINGS=true.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { DRAWING_INSTRUCTION } from "../src/ai/explain-drawings";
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
