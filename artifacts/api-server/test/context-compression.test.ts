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
import { compressConversationWindow, trackTopic } from "../src/ai/context-compressor";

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

// Spec §6 active topic: deterministic, no model call.
test("CC-06 topic tracking: short follow-ups continue a topic; a new subject with no shared words changes it", () => {
  const laptop = ["ابحث لي عن لابتوب للبرمجة، ميزانيتي أقل من 400 دينار", "أرخص", "لابتوب بذاكرة 16 جيجا للبرمجة"];
  assert.deepEqual(trackTopic(laptop), { activeTopic: laptop[0], topicChanged: false });
  assert.equal(trackTopic(laptop, ["والثاني؟"]).topicChanged, false);
  assert.equal(trackTopic(laptop, ["اشرح لي كيف تعمل الطاقة الشمسية والبطاريات"]).topicChanged, true);
  const moved = trackTopic([...laptop, "اشرح لي كيف تعمل الطاقة الشمسية والبطاريات"]);
  assert.equal(moved.activeTopic, "اشرح لي كيف تعمل الطاقة الشمسية والبطاريات");
  assert.equal(moved.topicChanged, false);
  // Deterministic: the same input gives the same output.
  assert.deepEqual(trackTopic(laptop, ["وصفة كبسة دجاج سهلة للعشاء"]), trackTopic(laptop, ["وصفة كبسة دجاج سهلة للعشاء"]));
});

test("CC-07 the digest carries activeTopic and topicChanged; constraints are kept, never dropped for them", () => {
  const turns = [
    { turnIndex: 1, role: "user" as const, text: "ابحث لي عن لابتوب للبرمجة، ميزانيتي أقل من 400 دينار" },
    { turnIndex: 2, role: "assistant" as const, text: "وجدت عدة خيارات." },
    { turnIndex: 3, role: "user" as const, text: "اشرح لي كيف تعمل الطاقة الشمسية والبطاريات" },
    { turnIndex: 4, role: "assistant" as const, text: "تعمل الألواح..." },
  ];
  const digest = compressConversationWindow({ turns, hotWindowSize: 2 }).l2WarmDigest!;
  assert.equal(digest.activeTopic, turns[0].text);
  assert.equal(digest.topicChanged, true);
  assert.ok(digest.constraints.some((item) => item.includes("400")));
});

test("CC-08 the model sees topicChanged and the instruction not to carry the old topic's constraints", () => {
  const history: NonNullable<ModelContext["history"]> = [
    { actor: "USER", body: "ابحث لي عن لابتوب للبرمجة، ميزانيتي أقل من 400 دينار" },
    { actor: "ASSISTANT", body: "وجدت عدة خيارات." },
  ];
  for (let index = 0; index < 6; index++) history.push(
    { actor: "USER", body: `لابتوب للبرمجة رقم ${index} بشاشة كبيرة` },
    { actor: "ASSISTANT", body: "خيارات اللابتوب." },
  );
  const rows = modelMessagesFor("اشرح لي كيف تعمل الطاقة الشمسية والبطاريات", { history });
  const system = String(rows[0].content);
  const data = String(rows.at(-1)!.content);
  assert.ok(system.includes("do not carry that earlier topic's constraints"));
  assert.ok(data.includes('"topicChanged":true'), data.slice(0, 600));
  assert.ok(data.includes("activeTopic"));
  const same = String(modelMessagesFor("لابتوب للبرمجة أخف وزنا", { history }).at(-1)!.content);
  assert.ok(!same.includes('"topicChanged":true'));
});
