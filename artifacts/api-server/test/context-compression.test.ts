/**
 * B3 — what a long conversation settled stays in the model's context, bounded, with no model call.
 * Captured at the single request assembly point (modelMessagesFor), like the D17 baseline.
 *   CC-01 after 60 turns, early constraints, rejected options and decisions are still in <dinar_data>
 *   CC-02 nothing private passes: phones and emails from old turns are masked
 *   CC-03 the request stays within MAX_MODEL_INPUT_CHARS however long the history is
 *   CC-04 the server's operation state (open draft, pending review, agreements) is in the context
 *   CC-05 a short conversation adds nothing (no digest without older turns)
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_MODEL_INPUT_CHARS, modelMessagesFor, type ModelContext } from "../src/ai/model-turn";

const filler = (index: number) => [
  { actor: "USER" as const, body: `سؤال عام رقم ${index} عن الطاقة الشمسية والبطاريات وطريقة التركيب` },
  { actor: "ASSISTANT" as const, body: `إجابة عامة رقم ${index}: ${"تفاصيل تقنية حول الألواح والبطاريات. ".repeat(8)}` },
];
const longHistory: NonNullable<ModelContext["history"]> = [
  { actor: "USER", body: "ابحث لي عن لابتوب للبرمجة، ميزانيتي أقل من 400 دينار" },
  { actor: "ASSISTANT", body: "وجدت عدة خيارات." },
  { actor: "USER", body: "لا أريد مستعمل، فقط جديد" },
  { actor: "ASSISTANT", body: "حسنًا، الجديد فقط." },
  { actor: "USER", body: "اخترت التوصيل للبيت، ورقمي 0791234567 وبريدي me@example.com" },
  { actor: "ASSISTANT", body: "تم تسجيل التفضيل." },
  ...Array.from({ length: 27 }, (_, index) => filler(index + 1)).flat(),
];
const dataOf = (message: string, context: ModelContext) => {
  const messages = modelMessagesFor(message, context);
  const last = String(messages.at(-1)!.content);
  const data = last.match(/<dinar_data>([\s\S]*?)<\/dinar_data>/)?.[1] ?? "";
  return { messages, data, size: messages.reduce((sum, item) => sum + String(item.content).length, 0) };
};

test("CC-01 after 60 turns, early constraints, rejections and decisions are still in context", () => {
  assert.ok(longHistory.length >= 60);
  const { data } = dataOf("طيب ورني الخيارات من جديد", { history: longHistory });
  const parsed = JSON.parse(data) as { conversationDigest?: { constraints: string[]; rejectedOptions: string[]; settledDecisions: string[] } };
  assert.ok(parsed.conversationDigest, data.slice(0, 300));
  assert.ok(parsed.conversationDigest.constraints.some((item) => item.includes("400")), JSON.stringify(parsed.conversationDigest));
  assert.ok(parsed.conversationDigest.rejectedOptions.some((item) => item.includes("مستعمل")));
  assert.ok(parsed.conversationDigest.settledDecisions.some((item) => item.includes("التوصيل")));
});

test("CC-02 phones and emails from old turns never reach the model", () => {
  const { messages } = dataOf("كمل", { history: longHistory });
  const all = messages.map((item) => String(item.content)).join("\n");
  assert.doesNotMatch(all, /0791234567/);
  assert.doesNotMatch(all, /me@example\.com/);
});

test("CC-03 the request stays within the input bound however long the history is", () => {
  const huge = Array.from({ length: 120 }, (_, index) => filler(index)).flat();
  const { size } = dataOf("لخص", { history: [...longHistory, ...huge] });
  assert.ok(size <= MAX_MODEL_INPUT_CHARS, `${size} > ${MAX_MODEL_INPUT_CHARS}`);
});

test("CC-04 the server's operation state is in the context, first", () => {
  const operationState = {
    openListingDraft: { title: "كاميرا كانون", step: "price" },
    pendingReview: { action: "ADD_TO_CART", awaiting: "تأكيد المستخدم" },
    acceptedAgreements: [{ title: "ساعة", agreedPrice: "25.000 JOD", quantity: 1 }],
  };
  const { data } = dataOf("ما هي عاصمة الأردن؟", { history: longHistory, operationState });
  const parsed = JSON.parse(data) as Record<string, unknown>;
  assert.deepEqual(parsed.operationState, operationState);
  assert.ok(data.indexOf("operationState") < data.indexOf("conversationDigest"), "server state comes before the digest");
});

test("CC-05 a short conversation adds no digest", () => {
  const { data } = dataOf("مرحبا", { history: longHistory.slice(0, 4) });
  assert.doesNotMatch(data, /conversationDigest/);
});
