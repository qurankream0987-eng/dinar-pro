/**
 * G-05 — provisional reply streaming (MOCK gateway client; no network, no paid calls).
 * The streamed tool call is reassembled into the non-streaming result, so the final turn is identical;
 * drafts only ever carry the `conversationalReply` text, never cards or tool arguments.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { OpenAICompatibleChatGateway } from "../src/ai/model-gateway";
import { extractReplyDraft, replyDraftSender, type ReplyDraftEvent, withReplyDraftSink, currentReplyDraftSink } from "../src/ai/reply-draft-stream";

const TOOL = { name: "dinarConversationTurn", description: "turn", parameters: { type: "object", properties: {} } } as any;
const MODEL = "google/gemma-4-31b-it";

function seeded(seed: number) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

const SAMPLES = ["لا", "نعم", "تمام، هذا أرخص خيار: 15 دينار.", 'قال "أبيها" \\ بس مو الحين\nسطر ثاني', "🙂 emoji 👍🏽 ok", "مرحبا! كيف أقدر أساعدك؟"];

function chunked(text: string, rnd: () => number): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    const n = 1 + Math.floor(rnd() * 7);
    out.push(text.slice(i, i + n));
    i += n;
  }
  return out;
}

function fakeClient(argsJson: string, rnd: () => number, calls: { stream: boolean }[]) {
  return {
    chat: {
      completions: {
        create: async (params: any) => {
          calls.push({ stream: Boolean(params.stream) });
          const base = { id: "c1", model: MODEL };
          if (!params.stream)
            return { ...base, object: "chat.completion", created: 0, usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
              choices: [{ index: 0, finish_reason: "tool_calls", logprobs: null, message: { role: "assistant", content: null, refusal: null,
                tool_calls: [{ id: "t1", type: "function", function: { name: TOOL.name, arguments: argsJson } }] } }] };
          const pieces = chunked(argsJson, rnd);
          return (async function* () {
            for (const [k, p] of pieces.entries())
              yield { ...base, choices: [{ index: 0, finish_reason: null, delta: { tool_calls: [{ index: 0, ...(k === 0 ? { id: "t1", function: { name: TOOL.name, arguments: p } } : { function: { arguments: p } }) }] } }] };
            yield { ...base, choices: [{ index: 0, finish_reason: "tool_calls", delta: {} }] };
            yield { ...base, choices: [], usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 } };
          })();
        },
      },
    },
  } as any;
}

const gateway = (client: any) => new OpenAICompatibleChatGateway(client, { provider: "OPENROUTER" as any, requestedModel: MODEL });

test("G05-1 extractor decodes partial JSON strings and never shows half an escape", () => {
  assert.equal(extractReplyDraft('{"x":1'), undefined);
  assert.equal(extractReplyDraft('{"conversationalReply":"لا'), "لا");
  assert.equal(extractReplyDraft('{"conversationalReply":"a\\'), "a");
  assert.equal(extractReplyDraft('{"conversationalReply":"a\\u06'), "a");
  assert.equal(extractReplyDraft('{"conversationalReply":"a\\ud83d'), "a");
  assert.equal(extractReplyDraft('{"conversationalReply":"a\\ud83d\\ude42"'), "a🙂");
  assert.equal(extractReplyDraft('{"conversationalReply" : "x\\n\\"y\\"","cards":[]}'), 'x\n"y"');
});

test("G05-2 streaming is off without a sink and when DINAR_AI_STREAMING=false", async () => {
  assert.equal(currentReplyDraftSink(), undefined);
  await withReplyDraftSink(() => {}, async () => {
    assert.ok(currentReplyDraftSink({}));
    assert.equal(currentReplyDraftSink({ DINAR_AI_STREAMING: "false" }), undefined);
  });
});

test("G05-3 500 streamed turns: drafts are monotonic prefixes, final draft = reply, result identical to non-streamed", async () => {
  const rnd = seeded(2026);
  for (let n = 0; n < 500; n++) {
    const reply = SAMPLES[n % SAMPLES.length]! + (n % 3 ? ` #${n}` : "");
    const argsJson = JSON.stringify({ conversationalReply: reply, cards: [{ ref: `L${n}` }], action: "SEARCH" });
    const calls: { stream: boolean }[] = [];
    const drafts: string[] = [];
    const streamed = await withReplyDraftSink((t) => drafts.push(t), () =>
      gateway(fakeClient(argsJson, rnd, calls)).proposeToolCall([{ role: "user", content: "x" }] as any, [TOOL]));
    const plain = await gateway(fakeClient(argsJson, rnd, calls)).proposeToolCall([{ role: "user", content: "x" }] as any, [TOOL]);
    assert.deepEqual(calls.map((c) => c.stream), [true, false]);
    assert.deepEqual((streamed as any).arguments ?? streamed, (plain as any).arguments ?? plain, `turn ${n}`);
    assert.ok(drafts.length >= 1, `turn ${n} drafts`);
    assert.equal(drafts.at(-1), reply, `turn ${n} final draft`);
    for (let i = 1; i < drafts.length; i++) assert.ok(drafts[i]!.startsWith(drafts[i - 1]!), `turn ${n} prefix`);
    for (const d of drafts) assert.ok(!d.includes("L" + n) || reply.includes("L" + n), "card refs never leak into drafts");
  }
});

test("G05-4 a throwing sink never breaks the model call", async () => {
  const argsJson = JSON.stringify({ conversationalReply: "نعم" });
  const r = await withReplyDraftSink(() => { throw new Error("closed"); }, () =>
    gateway(fakeClient(argsJson, seeded(1), [])).proposeToolCall([{ role: "user", content: "x" }] as any, [TOOL]));
  assert.ok(r);
});

// Non-OpenRouter providers keep their canonical non-streaming request: asserted on the real route by
// deepseek-chat-compatibility DS-01 (`stream` must be absent).

test("G05-5 catalog gateways stream too and report time to the first reply text; Groq stays non-streamed", async () => {
  const argsJson = JSON.stringify({ conversationalReply: "أهلاً بك، كيف أساعدك اليوم؟" });
  for (const provider of ["VERCEL", "CLOUDFLARE", "GEMINI", "OPENROUTER"]) {
    const calls: { stream: boolean }[] = [];
    const r = await withReplyDraftSink(() => {}, () =>
      new OpenAICompatibleChatGateway(fakeClient(argsJson, seeded(3), calls), { provider: provider as any, requestedModel: MODEL }).proposeToolCall([{ role: "user", content: "x" }] as any, [TOOL]));
    assert.deepEqual(calls, [{ stream: true }], provider);
    assert.equal(typeof r.firstTokenMs, "number", provider);
    assert.ok(r.firstTokenMs! <= r.latencyMs!, provider);
  }
  const calls: { stream: boolean }[] = [];
  const r = await withReplyDraftSink(() => {}, () =>
    new OpenAICompatibleChatGateway(fakeClient(argsJson, seeded(3), calls), { provider: "GROQ" as any, requestedModel: MODEL }).proposeToolCall([{ role: "user", content: "x" }] as any, [TOOL]));
  assert.deepEqual(calls, [{ stream: false }]);
  assert.equal(r.firstTokenMs, undefined);
});

test("G05-W a written turn on the configured endpoint streams only with DINAR_WRITTEN_STREAMING, with the same result", async () => {
  const before = process.env.DINAR_WRITTEN_STREAMING;
  const args = JSON.stringify({ conversationalReply: "تمام، هذا الجواب كاملًا.", cards: [] });
  const ask = async () => {
    const calls: { stream: boolean }[] = [];
    const drafts: string[] = [];
    const compatible = new OpenAICompatibleChatGateway(fakeClient(args, seeded(3), calls), { provider: "OPENAI_COMPATIBLE" as any, requestedModel: MODEL });
    const result = await withReplyDraftSink((text) => drafts.push(text), () => compatible.proposeToolCall([{ role: "user", content: "س" }] as any, [TOOL]));
    const { latencyMs: _latency, firstTokenMs: _first, ...same } = result as any;
    return { stream: calls[0]!.stream, last: drafts.at(-1), same };
  };
  try {
    delete process.env.DINAR_WRITTEN_STREAMING;
    const off = await ask();
    process.env.DINAR_WRITTEN_STREAMING = "true";
    const on = await ask();
    assert.deepEqual([off.stream, off.last], [false, undefined]);
    assert.deepEqual([on.stream, on.last], [true, "تمام، هذا الجواب كاملًا."]);
    assert.deepEqual(on.same, off.same);
  } finally {
    if (before === undefined) delete process.env.DINAR_WRITTEN_STREAMING; else process.env.DINAR_WRITTEN_STREAMING = before;
  }
});

test("a draft sends only what was added, and the pieces rebuild the text", () => {
  const events: ReplyDraftEvent[] = [];
  let clock = 0;
  const sink = replyDraftSender((event) => events.push(event), 60, () => clock);
  const answer = "جملة من الجواب الطويل. ".repeat(300);
  const show = () => events.reduce((text, event) => text.slice(0, event.at) + event.text, "");
  for (let end = 4; end <= answer.length; end += 4) { clock += 16; sink(answer.slice(0, end)); }
  assert.ok(answer.startsWith(show()) && answer.length - show().length < 20);
  assert.ok(events.reduce((sum, event) => sum + event.text.length, 0) <= answer.length);
  // A second attempt starts a new text: it replaces the first.
  clock += 100; sink("بداية أخرى");
  assert.equal(show(), "بداية أخرى");
  assert.deepEqual(events.map((event) => event.seq), events.map((_, index) => index + 1));
});
