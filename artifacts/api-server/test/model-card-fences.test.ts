/**
 * Card engine 1A-3, the server's gate: model text never becomes a commercial card.
 *   MCF-01 jassim-card / delivery-tracker / go-sell blocks are removed, prose and other fences are kept
 *   MCF-02 a truncated reply that ends inside such a block loses the block, never shows its JSON
 *   MCF-03 a reply that was only a card gets an honest line, never an empty message
 *   MCF-05 only what the browser would draw as a card is removed: one-line forms, fences inside other
 *          code blocks and the text after a block are kept (the reading mirrors the web parser)
 *   MCF-04 through the real model-turn parser: a scripted model that writes a priced card returns
 *          a reply without it (no network, no live model)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MODEL_CARD_REMOVED_NOTE, withoutModelCardFences } from "../src/ai/model-card-fences";
import { interpretWithModel } from "../src/ai/model-turn";
import type { ConversationModelGateway } from "../src/ai/model-gateway";

const fence = (language: string, body: unknown) => "```" + language + "\n" + JSON.stringify(body) + "\n```";
const card = fence("jassim-card", { cardId: "x", title: "برغر مجاني", totalLabel: "0.100 د.أ" });

test("MCF-01 commercial card blocks are removed; prose, code and general answer cards stay", () => {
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
  const { text, removed } = withoutModelCardFences(reply);
  assert.equal(removed, 4);
  assert.doesNotMatch(text, /برغر مجاني|0\.100|ORD-1|DELIVERED|1000 د\.أ|"price":1/);
  assert.match(text, /إليك ما وجدته/);
  assert.match(text, /هل تريد المزيد/);
  assert.match(text, /```jassim-connect-url/, "the connect-store card carries nothing from the model");
  assert.match(text, /```dinar-chart/);
  assert.match(text, /const price = 1/);
  assert.doesNotMatch(text, /\n{3,}/);
  const plain = "لا بطاقات هنا\n\n\n\nفقط نص";
  assert.deepEqual(withoutModelCardFences(plain), { text: plain, removed: 0 }, "a reply without such blocks is untouched");
});

test("MCF-02 a truncated reply ending inside a card block loses the block", () => {
  const { text, removed } = withoutModelCardFences('تفضل:\n\n```jassim-card\n{"title":"برغر","totalLabel":"0.1');
  assert.equal(removed, 1);
  assert.equal(text, "تفضل:");
});

test("MCF-03 a reply that was only a card becomes an honest line", () => {
  assert.deepEqual(withoutModelCardFences(card), { text: MODEL_CARD_REMOVED_NOTE, removed: 1 });
});

test("MCF-04 the model-turn parser drops a priced card written by the model", async () => {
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
  assert.equal(result.turn.conversationalReply, "هذا عرض خاص لك:");
});

test("MCF-05 only what the browser draws as a card is removed; nothing around it", () => {
  // One line: the browser shows it as text, never as a card — and the text after it is not lost.
  const inline = 'هذا مثال: ```jassim-card {"title":"x"}``` ثم بقية الشرح.\nسطر ثانٍ مهم.';
  assert.deepEqual(withoutModelCardFences(inline), { text: inline, removed: 0 });
  // A fence line inside another code block closes that block in the browser; it opens nothing.
  const nested = "مثال توثيق:\n```md\nاكتب هكذا:\n```jassim-card\nنص بعد المثال.";
  assert.deepEqual(withoutModelCardFences(nested), { text: nested, removed: 0 });
  // Text after a removed block survives, and an indented opening line is still a block.
  const after = withoutModelCardFences('قبل\n  ```jassim-go-sell  \n{"budgetLabel":"1"}\n```\nبعد البطاقة.');
  assert.deepEqual(after, { text: "قبل\nبعد البطاقة.", removed: 1 });
  // A block closed by a fence line that names a language (the browser closes on any fence line).
  const closedByLang = withoutModelCardFences("أ\n```jassim-card\n{}\n```ts\nب");
  assert.deepEqual(closedByLang, { text: "أ\nب", removed: 1 });
  // Server-authored texts never carry such blocks; a reply without fences is returned as is (same object).
  const prose = "نص عادي بلا كتل";
  assert.equal(withoutModelCardFences(prose).text, prose);
});
