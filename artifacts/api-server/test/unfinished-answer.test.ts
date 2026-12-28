/** An answer cut by the turn's deadline: what is kept, what is not (fake stream; no network). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { OpenAICompatibleChatGateway } from "../src/ai/model-gateway";
import { interpretWithModel, MODEL_TOOL } from "../src/ai/model-turn";
import { withReplyDraftSink } from "../src/ai/reply-draft-stream";
import { unfinishedAnswer, wholeSentences } from "../src/ai/unfinished-answer";

const LONG = "تحتاج معالجًا متوسطًا وبطاقة رسوم مستعملة لتبقى ضمن الميزانية. ".repeat(5);
const head = (fields: Record<string, unknown>) => `${JSON.stringify(fields).slice(0, -1)},"conversationalReply":"`;
const OPEN = `${head({ responseKind: "CONVERSATIONAL_RESPONSE" })}${LONG}ثم ابحث عن ذاكر`;

/** Writes the pieces, then never finishes until the call is aborted. */
const stuck = (pieces: string[]) => ({ chat: { completions: { create: async (_: unknown, options: { signal?: AbortSignal }) => (async function* () {
  for (const [index, piece] of pieces.entries())
    yield { id: "c", model: "m", choices: [{ index: 0, finish_reason: null, delta: { tool_calls: [{ index: 0, ...(index ? {} : { id: "t", }), function: { ...(index ? {} : { name: MODEL_TOOL.name }), arguments: piece } }] } }] };
  await new Promise((_, reject) => options.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true }));
})() } } }) as any;
const run = (pieces: string[], deadlineMs = 300, context = {}) => withReplyDraftSink(() => {}, () =>
  interpretWithModel(new OpenAICompatibleChatGateway(stuck(pieces), { provider: "OPENROUTER" as any, requestedModel: "google/gemma-4-31b-it" }), "جمّع لي كمبيوتر", context as any, deadlineMs));

test("only whole sentences are kept, and never half a card", () => {
  assert.equal(wholeSentences("أول جملة. ثاني جم"), "أول جملة.");
  assert.equal(wholeSentences("مقدمة.\n```dinar-bill\n{\"a\":1.\n"), "مقدمة.");
  assert.equal(wholeSentences("مقدمة.\n```dinar-bill\n{}\n```\nبعدها"), "مقدمة.\n```dinar-bill\n{}\n```");
  assert.equal(wholeSentences("بلا نهاية"), "");
});

test("too little text, or a turn that proposes anything besides words, is not kept", () => {
  assert.ok(unfinishedAnswer(OPEN));
  assert.equal(unfinishedAnswer(undefined), undefined);
  assert.equal(unfinishedAnswer(`${head({ responseKind: "CONVERSATIONAL_RESPONSE" })}قصير. و`), undefined);
  assert.equal(unfinishedAnswer(`${head({ responseKind: "SEARCH_INTENT" })}${LONG}`), undefined);
  assert.equal(unfinishedAnswer(`${head({ responseKind: "GROUNDED_ADVICE", suggestedAction: "SEARCH" })}${LONG}`), undefined);
});

test("switched off the turn times out as before; switched on it keeps what the user already read", async () => {
  const pieces = OPEN.match(/[\s\S]{1,9}/gu)!;
  delete process.env.DINAR_KEEP_WRITTEN_ANSWER;
  const before = await run(pieces);
  assert.deepEqual([before.ok, (before as any).reason], [false, "TIMEOUT"]);
  process.env.DINAR_KEEP_WRITTEN_ANSWER = "true";
  try {
    const kept = await run(pieces) as any;
    assert.equal(kept.ok, true);
    assert.ok(kept.turn.conversationalReply.startsWith(LONG.trim()));
    assert.match(kept.turn.conversationalReply, /قل «أكمل»/u);
    assert.doesNotMatch(kept.turn.conversationalReply, /ذاكر/u);
    assert.equal(kept.modelCall.calls.at(-1).outcome, "TIMEOUT");
    const silent = await run([]);
    assert.deepEqual([silent.ok, (silent as any).reason], [false, "TIMEOUT"]);
  } finally { delete process.env.DINAR_KEEP_WRITTEN_ANSWER; }
});

test("an answer that stops growing is finished with what was written, long before the deadline", async () => {
  process.env.DINAR_KEEP_WRITTEN_ANSWER = "true";
  try {
    const args = JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", conversationalReply: LONG.trim() }).slice(0, -1);
    const startedAt = Date.now();
    const kept = await run([args], 40_000) as any;
    const waited = Date.now() - startedAt;
    assert.ok(waited >= 8_000 && waited < 12_000, `${waited} ms`);
    // Every word was there; only the call's own end never came: no «انتهى وقت الإجابة».
    assert.deepEqual([kept.ok, kept.turn.conversationalReply], [true, LONG.trim()]);
  } finally { delete process.env.DINAR_KEEP_WRITTEN_ANSWER; }
});

test("an answer past the length it may have ends at a whole sentence, at once and with nothing to continue", async () => {
  process.env.DINAR_KEEP_WRITTEN_ANSWER = "true";
  try {
    const startedAt = Date.now();
    const kept = await run([OPEN], 40_000, { maxReplyChars: 200 }) as any;
    assert.ok(Date.now() - startedAt < 3_000);
    assert.deepEqual([kept.ok, kept.turn.conversationalReply], [true, LONG.trim()]);
  } finally { delete process.env.DINAR_KEEP_WRITTEN_ANSWER; }
});
