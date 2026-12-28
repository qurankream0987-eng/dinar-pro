import { test } from "node:test";
import assert from "node:assert/strict";
import { replacedTurns } from "../src/features/ai/card-turns";
import type { AiMessage } from "../src/features/ai/ai-api";

const said = (id: string, body: string, fromCard?: string) => ({ id, role: "USER", body, createdAt: "", blocks: [], ...(fromCard ? { fromCard } : {}) }) as AiMessage;
const reply = (id: string, payload?: Record<string, unknown>, more: Record<string, unknown> = {}) =>
  ({ id, role: "ASSISTANT", body: "نص", createdAt: "", blocks: payload ? [{ type: "SURFACE", version: 1, payload }] : [], ...more }) as unknown as AiMessage;
const bird = (campaign: string) => ({ surface: "PROMOTION", promotion: { jassimBird: { kind: "MERCHANT", card: { id: campaign } } } });
const shown = (messages: AiMessage[], answering = false) => {
  const gone = replacedTurns(messages, answering);
  return messages.filter((message) => gone.get(message.id) !== "GONE").map((message) => message.id);
};

test("a pressed card gives its place to the card that answers it, press after press", () => {
  const first = [said("u1", "بدي أروّج"), reply("a1", { surface: "PROMOTION" }), said("u2", "روّج", "a1"), reply("a2", { surface: "COMMERCE" })];
  assert.deepEqual(shown(first), ["u1", "a2"]);
  assert.deepEqual(shown([...first, said("u3", "موافق", "a2"), reply("a3", { surface: "COMMERCE" })]), ["u1", "a3"]);
});

test("while the answer is on its way the card stays and the button's words are not a message", () => {
  const waiting = [reply("a1", { surface: "PROMOTION" }), said("u2", "روّج", "a1")];
  assert.deepEqual(shown([...waiting, { ...reply("local"), body: "" }], true), ["a1", "local"]);
  assert.deepEqual(shown(waiting), ["a1", "u2"], "a press that got no answer is shown");
});

test("what must stay stays: an answer in words, search results, a carried-out action, a typed message", () => {
  assert.deepEqual(shown([reply("a1", { surface: "PROMOTION" }), said("u2", "كيف؟", "a1"), reply("a2")]), ["a1", "u2", "a2"]);
  const results = { ...reply("a1"), blocks: [{ type: "LISTING_RESULTS", version: 1, payload: {} }] } as unknown as AiMessage;
  assert.deepEqual(shown([results, said("u2", "اشتري العرض 1", "a1"), reply("a2", { surface: "ORDER" })]), ["a1", "u2", "a2"]);
  assert.deepEqual(shown([reply("a1", { surface: "SELL" }, { receipts: [{}] }), said("u2", "روّج", "a1"), reply("a2", { surface: "PROMOTION" })]), ["a1", "u2", "a2"]);
  assert.deepEqual(shown([reply("a1", { surface: "PROMOTION" }), said("u2", "روّج"), reply("a2", { surface: "PROMOTION" })]), ["a1", "u2", "a2"]);
  assert.equal(replacedTurns([reply("a1", { surface: "ADVICE" }, { body: "ش".repeat(400) }), said("u2", "نعم", "a1"), reply("a2", { surface: "SELL" })]).get("a1"), "WORDS");
});

test("one campaign is one card, also when it is changed from the composer", () => {
  const list = [reply("a1", bird("c1")), said("u2", "الجائزة: خصم 15%"), reply("a2", bird("c1")), said("u3", "حملة أخرى"), reply("a3", bird("c2"))];
  assert.deepEqual(shown(list), ["u2", "a2", "u3", "a3"]);
});
