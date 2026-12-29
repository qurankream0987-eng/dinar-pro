/** A model that falls into a loop: stopped early, answered by the next model, mended before the user (fake streams; no network). */
import { test } from "node:test";
import assert from "node:assert/strict";
import { endsInLoop, mendedReply, withListLines, withoutLoopTail, withoutStrayScript, withoutStrayTags } from "../src/ai/broken-answer";
import { OpenAICompatibleChatGateway } from "../src/ai/model-gateway";
import { conversationHistory, interpretWithModel, MODEL_TOOL } from "../src/ai/model-turn";
import { withReplyDraftSink } from "../src/ai/reply-draft-stream";

const ANSWER = "أنا جاسم، المساعد الذكي الخاص بك في التسوق والبيع.";
const SEEN = `${"`".repeat(3000)}\ncertain information is known; use standard procedure to generate a card or list. Note:\n${"``` ".repeat(200)}\n${ANSWER}\n${"`".repeat(2000)}`;
const args = (reply: string) => JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: reply });

let sent = 0;
const client = (text: string) => ({ chat: { completions: { create: async (params: any, options: { signal?: AbortSignal }) => {
  if (!params.stream) return { id: "c", model: "m", choices: [{ index: 0, finish_reason: "tool_calls", message: { tool_calls: [{ id: "t", type: "function", function: { name: MODEL_TOOL.name, arguments: text } }] } }] };
  return (async function* () {
    for (let at = 0; at < text.length; at += 4) {
      if (options.signal?.aborted) return;
      sent += 1;
      yield { id: "c", model: "m", choices: [{ index: 0, finish_reason: null, delta: { tool_calls: [{ index: 0, ...(at ? {} : { id: "t" }), function: { ...(at ? {} : { name: MODEL_TOOL.name }), arguments: text.slice(at, at + 4) } }] } }] };
    }
    yield { id: "c", model: "m", choices: [{ index: 0, finish_reason: "tool_calls", delta: {} }] };
  })();
} } } }) as any;
const gateway = (text: string, fallback?: any) => new OpenAICompatibleChatGateway(client(text), { provider: "OPENROUTER" as any, requestedModel: "google/gemma-4-31b-it" }, fallback);

test("a loop is told from ordinary writing", () => {
  assert.ok(endsInLoop("نص ".concat("`".repeat(12))));
  assert.ok(endsInLoop("```\\n".repeat(40)) && endsInLoop("ها ".repeat(60)) && endsInLoop("\n".repeat(160)));
  for (const fine of ["```js\nconst a = 1;\n```\n```", `|${" --- |".repeat(20)}`, "-".repeat(80), "هههههههههه", ANSWER.repeat(5)]) assert.equal(endsInLoop(fine), false, fine);
});

test("the reply seen on Acceptance is mended; ordinary replies are untouched", () => {
  assert.deepEqual(mendedReply(SEEN), { text: ANSWER, mended: true });
  assert.equal(mendedReply("`".repeat(500)).text, "");
  assert.equal(mendedReply(`Here is the plan. ${"`".repeat(90)}`).text, "Here is the plan.");
  assert.equal(mendedReply(`${ANSWER}\n${"نعم ".repeat(100)}`).text, ANSWER);
  for (const fine of [ANSWER, "مثال:\n```js\nlet a = 1;\n```\n```dinar-bill\n{\"items\":[]}\n```\nالنهاية", `| أ | ب |\n|${"-".repeat(38)}|---|\n| 1 | 2 |`, `| أ | ب |\n|${"-".repeat(90)}|---|\n${"=".repeat(120)}`, "`كود` ثم `آخر` ثم `ثالث` ثم `رابع` ثم `خامس`"]) assert.deepEqual(mendedReply(fine), { text: fine, mended: false });
  const long = "كلمة مختلفة رقم ".concat(Array.from({ length: 900 }, (_, i) => `ك${i}`).join(" "));
  const started = performance.now();
  assert.equal(mendedReply(long).mended, false);
  assert.ok(performance.now() - started < 100);
});

test("a looping stream is cut, the next model answers, and the user never sees the loop", async () => {
  const drafts: string[] = [];
  sent = 0;
  const result: any = await withReplyDraftSink((text) => drafts.push(text), () => interpretWithModel(gateway(args(SEEN), gateway(args(ANSWER))), "من أنت؟", {} as any, 5000));
  assert.equal(result.ok, true);
  assert.equal(result.turn.conversationalReply, ANSWER);
  assert.ok(sent < 120, `${sent} pieces were read`);
  assert.ok(drafts.length && drafts.every((draft) => !draft.includes("````")));
  assert.ok(result.modelCall.calls.length >= 2);
});

test("an unstreamed loop is mended, and one without words is a failure", async () => {
  assert.equal(((await interpretWithModel(gateway(args(SEEN)), "من أنت؟", {} as any, 5000)) as any).turn.conversationalReply, ANSWER);
  assert.equal((await interpretWithModel(gateway(args("`".repeat(900))), "من أنت؟", {} as any, 5000)).ok, false);
});

test("a looping answer saved earlier does not go back to the model", () => {
  const { recent } = conversationHistory({ history: [{ actor: "USER", body: "من أنت؟" }, { actor: "ASSISTANT", body: SEEN }] } as any, "شكرًا");
  assert.deepEqual(recent.map((item) => item.content), ["من أنت؟", ANSWER]);
});

test("East Asian text nobody asked for leaves an Arabic answer; asked for, it stays", () => {
  const advice = "اختر لابتوب بذاكرة 16.\nالشاشة 14 بوصة مريحة.\n\n如果您需要更多帮助，请告诉我。";
  assert.equal(withoutStrayScript(advice, "شو أفضل لابتوب؟"), "اختر لابتوب بذاكرة 16.\nالشاشة 14 بوصة مريحة.");
  assert.equal(withoutStrayScript("الترجمة: 你好", "ترجم مرحبا للصينية"), "الترجمة: 你好");
  assert.equal(withoutStrayScript("你好", "مرحبا"), "你好");
});

test("a numbered list written on one line gets its lines; prices and dates do not", () => {
  assert.equal(withListLines("خياراتك: 1. لابتوب خفيف 2. لابتوب ألعاب 3. جهاز لوحي"), "خياراتك:\n1. لابتوب خفيف\n2. لابتوب ألعاب\n3. جهاز لوحي");
  for (const text of ["السعر 1. ثم 2. فقط", "| 1. أ | 2. ب | 3. ج |", "وصل في 3. يناير و 4. فبراير و 5. مارس"]) assert.equal(withListLines(text), text);
});

test("a closing tag nothing opened becomes the line break it stood for; real HTML stays", async () => {
  const seen = "صعب تلبي احتياجاتك. </body>للأداء العملي: </body>### المواصفات </body>- المعالج i5 </body>- الذاكرة 8GB؟</a>";
  const clean = "صعب تلبي احتياجاتك.\nللأداء العملي:\n### المواصفات\n- المعالج i5\n- الذاكرة 8GB؟";
  assert.equal(withoutStrayTags(seen), clean);
  assert.equal(((await interpretWithModel(gateway(args(seen)), "بدي لابتوب", {} as any, 5000)) as any).turn.conversationalReply, clean);
  assert.equal(withoutStrayTags("المعالج i5 </bo"), "المعالج i5", "a draft cut inside the tag");
  for (const text of ["اكتب `</body>` في النهاية", "```html\n<p>أ</p>\n</body>\n```", "الوسم <p>نص</p> فقرة", "5 < 7 و 9 > 3", "سعر أقل"]) assert.equal(withoutStrayTags(text), text);
});

test("words outside the answer tool are cut early when a second model stands ready, and waited for when none does", async () => {
  let pieces = 0;
  const talking = (key: "content" | "reasoning_content", pauseMs: number, count: number) => ({ chat: { completions: { create: async (_params: any, options: { signal?: AbortSignal }) => (async function* () {
    for (let i = 0; i < count; i += 1) {
      await new Promise((done) => setTimeout(done, pauseMs));
      if (options.signal?.aborted) return;
      pieces += 1;
      yield { id: "c", model: "m", choices: [{ index: 0, finish_reason: null, delta: { [key]: `كلمة${i} ` } }] };
    }
    yield { id: "c", model: "m", choices: [{ index: 0, finish_reason: "stop", delta: {} }] };
  })() } } }) as any;
  const first = (client: any, fallback?: any) => new OpenAICompatibleChatGateway(client, { provider: "OPENROUTER" as any, requestedModel: "google/gemma-4-31b-it" }, fallback);
  const ask = (active: any) => withReplyDraftSink(() => {}, () => active.proposeToolCall([{ role: "user", content: "مرحبا" }], [MODEL_TOOL], { firstWordMs: 4000 }));
  const startedAt = Date.now();
  await assert.rejects(ask(first(talking("content", 100, 80), gateway(args(ANSWER)))) as Promise<unknown>, (error: any) => error.detail === "NO_TOOL_CALL");
  assert.ok(Date.now() - startedAt < 4500 && pieces < 45, `${Date.now() - startedAt} ms, ${pieces} pieces`);
  pieces = 0;
  await assert.rejects(ask(first(talking("content", 100, 32))) as Promise<unknown>, (error: any) => error.detail === "NO_TOOL_CALL");
  assert.equal(pieces, 32, "nothing else could answer: read to its end");
  pieces = 0;
  await assert.rejects(ask(first(talking("reasoning_content", 100, 40), gateway(args(ANSWER)))) as Promise<unknown>);
  assert.equal(pieces, 40, "thoughts are given longer");
});

const LONG = "أهلاً بك! الحفاظ على بطارية الجوال يعتمد على الحرارة ونمط الشحن. اشحن بين عشرين وثمانين بالمئة كلما استطعت. تجنّب ترك الجوال في السيارة تحت الشمس. استخدم الشاحن الأصلي أو شاحناً موثوقاً. خفّف سطوع الشاشة وأغلق التطبيقات التي تعمل في الخلفية.";

test("the loop is cut from the end of a text, and a text without a loop is kept whole", () => {
  assert.equal(withoutLoopTail(`${LONG} ${"ها ".repeat(80)}`).trim(), LONG);
  assert.equal(withoutLoopTail(LONG), LONG);
});

test("with written answers kept, the words before a loop are the answer and no other model is called", async () => {
  const before = process.env.DINAR_KEEP_WRITTEN_ANSWER;
  process.env.DINAR_KEEP_WRITTEN_ANSWER = "true";
  try {
    let fallbackCalled = false;
    const fallback = { ...gateway(args(ANSWER)), generate: async () => { fallbackCalled = true; throw new Error("not expected"); } } as any;
    const looping = args(`${LONG} ${"ها ".repeat(400)}`);
    const result: any = await withReplyDraftSink(() => {}, () => interpretWithModel(gateway(looping, fallback), "شو أحسن طريقة أحافظ فيها على بطارية الجوال؟", {} as any, 5000));
    assert.equal(result.ok, true);
    assert.equal(result.turn.conversationalReply, LONG);
    assert.equal(fallbackCalled, false);
    // Too little before the loop: the next model answers, as before.
    const short: any = await withReplyDraftSink(() => {}, () => interpretWithModel(gateway(args(`مرحبا. ${"ها ".repeat(400)}`), gateway(args(ANSWER))), "من أنت؟", {} as any, 5000));
    assert.equal(short.ok, true);
    assert.equal(short.turn.conversationalReply, ANSWER);
  } finally {
    if (before === undefined) delete process.env.DINAR_KEEP_WRITTEN_ANSWER;
    else process.env.DINAR_KEEP_WRITTEN_ANSWER = before;
  }
});
