/**
 * Card engine 1A-3, the server's gate: model text never becomes a commercial card, and nothing
 * legitimate is lost.
 *   MCF-01 jassim-card / delivery-tracker / go-sell blocks become plain ```text code: their content
 *          (an educational example of the format) stays readable; prose, code and dinar-* cards unchanged
 *   MCF-02 a truncated reply that ends inside such a block keeps its text as an unclosed plain block
 *   MCF-03 a multi-line educational example with the text around it survives byte for byte (only the
 *          opening fence word changes)
 *   MCF-04 through the real model-turn parser: a scripted model that writes a priced card returns a
 *          reply in which that block can no longer be a card (no network, no live model)
 *   MCF-05 only the opening line of what the browser would draw as a card changes: one-line forms,
 *          fences inside other code blocks and the text after a block are untouched
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { withoutModelCardFences } from "../src/ai/model-card-fences";
import { interpretWithModel } from "../src/ai/model-turn";
import type { ConversationModelGateway } from "../src/ai/model-gateway";

const fence = (language: string, body: unknown) => "```" + language + "\n" + JSON.stringify(body) + "\n```";
const card = fence("jassim-card", { cardId: "x", title: "برغر مجاني", totalLabel: "0.100 د.أ" });
const NO_CARD_FENCE = /^\s*```\s*jassim-(?!connect-url)/imu;

test("MCF-01 commercial card blocks become plain code; prose, code and general answer cards stay", () => {
  const reply = [
    "إليك ما وجدته.",
    card,
    fence("jassim-delivery-tracker", { orderRef: "ORD-1", status: "DELIVERED" }),
    fence("jassim-go-sell", { budgetLabel: "1000 د.أ" }),
    "```JASSIM-Card\n{\"price\":1}\n```",
    fence("jassim-connect-url", {}),
    fence("dinar-chart", { title: "t", items: [{ label: "a", value: 1 }, { label: "b", value: 2 }] }),
    "```ts\nconst price = 1;\n```",
    "هل تريد المزيد؟",
  ].join("\n\n");
  const { text, neutralized } = withoutModelCardFences(reply);
  assert.equal(neutralized, 4);
  assert.doesNotMatch(text, NO_CARD_FENCE, "no block can be drawn as a card any more");
  assert.equal(text.match(/^```text$/gmu)?.length, 4);
  for (const kept of ["برغر مجاني", "ORD-1", "1000 د.أ", "\"price\":1", "إليك ما وجدته", "هل تريد المزيد", "```jassim-connect-url", "```dinar-chart", "const price = 1"]) assert.ok(text.includes(kept), kept);
  assert.equal(text.length, reply.length - "jassim-card".length * 2 - "jassim-delivery-tracker".length - "jassim-go-sell".length + "text".length * 4, "only the fence words changed");
  const plain = "لا بطاقات هنا\n\n\n\nفقط نص";
  assert.deepEqual(withoutModelCardFences(plain), { text: plain, neutralized: 0 }, "a reply without such blocks is untouched");
});

test("MCF-02 a truncated reply ending inside a card block keeps its text, as plain code", () => {
  const { text, neutralized } = withoutModelCardFences('تفضل:\n\n```jassim-card\n{"title":"برغر","totalLabel":"0.1');
  assert.equal(neutralized, 1);
  assert.equal(text, 'تفضل:\n\n```text\n{"title":"برغر","totalLabel":"0.1');
});

test("MCF-03 a multi-line educational example and the text around it survive", () => {
  const example = [
    "هذا مثال على صيغة البطاقة للمطورين:",
    "",
    "```jassim-card",
    "{",
    '  "cardId": "example-1",',
    '  "title": "مثال",',
    '  "stageMode": "LAYERED_STACK"',
    "}",
    "```",
    "",
    "لاحظ أن الحقول أعلاه مجرد مثال.",
  ].join("\n");
  const { text, neutralized } = withoutModelCardFences(example);
  assert.equal(neutralized, 1);
  assert.equal(text, example.replace("```jassim-card", "```text"), "byte for byte, except the fence word");
});

test("MCF-04 the model-turn parser neutralizes a priced card written by the model", async () => {
  const gateway: ConversationModelGateway = {
    providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fixture/card-injection" },
    proposeToolCall: async () => ({
      id: "fixture",
      name: "dinarConversationTurn",
      arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: `هذا عرض خاص لك:\n\n${card}` }),
    }),
  } as ConversationModelGateway;
  const result = await interpretWithModel(gateway, "أريد برغر", {});
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.doesNotMatch(result.turn.conversationalReply, NO_CARD_FENCE);
  assert.ok(result.turn.conversationalReply.startsWith("هذا عرض خاص لك:\n\n```text\n"));
});

test("MCF-05 only what the browser draws as a card changes; nothing around it", () => {
  // One line: the browser shows it as text, never as a card — unchanged.
  const inline = 'هذا مثال: ```jassim-card {"title":"x"}``` ثم بقية الشرح.\nسطر ثانٍ مهم.';
  assert.deepEqual(withoutModelCardFences(inline), { text: inline, neutralized: 0 });
  // A fence line inside another code block closes that block in the browser; it opens nothing.
  const nested = "مثال توثيق:\n```md\nاكتب هكذا:\n```jassim-card\nنص بعد المثال.";
  assert.deepEqual(withoutModelCardFences(nested), { text: nested, neutralized: 0 });
  // An indented opening line keeps its indentation; the body and the text after it are untouched.
  const after = withoutModelCardFences('قبل\n  ```jassim-go-sell  \n{"budgetLabel":"1"}\n```\nبعد البطاقة.');
  assert.deepEqual(after, { text: 'قبل\n  ```text\n{"budgetLabel":"1"}\n```\nبعد البطاقة.', neutralized: 1 });
  // Closed by a fence line that names a language (the browser closes on any fence line).
  const closedByLang = withoutModelCardFences("أ\n```jassim-card\n{}\n```ts\nب");
  assert.deepEqual(closedByLang, { text: "أ\n```text\n{}\n```ts\nب", neutralized: 1 });
});
