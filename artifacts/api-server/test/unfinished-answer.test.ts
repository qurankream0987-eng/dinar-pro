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
const run = (pieces: string[]) => withReplyDraftSink(() => {}, () =>
  interpretWithModel(new OpenAICompatibleChatGateway(stuck(pieces), { provider: "OPENROUTER" as any, requestedModel: "google/gemma-4-31b-it" }), "جمّع لي كمبيوتر", {} as any, 300));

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
