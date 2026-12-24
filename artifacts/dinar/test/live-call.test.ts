/** Jassim Live in the chat: what is heard becomes one ordinary message, and only its own answer is spoken. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { liveTurns, openingSentence, loudness, spokenMoney, ON_SCREEN, spokenAnswer, type LiveChat } from "../src/features/ai/live-call";

function fakeChat(answers: Record<string, { text: string; after: number }>) {
  let now = 0;
  let work: { text: string; id: string; done: number } | undefined;
  let last: { id: string; text: string } | undefined = { id: "old", text: "رد سابق" };
  const sent: string[] = [];
  let stops = 0;
  const settle = () => { if (work && now >= work.done) { last = { id: work.id, text: work.text }; work = undefined; } };
  const chat: LiveChat = {
    busy: () => { settle(); return Boolean(work); },
    reply: () => last,
    send: (text) => { sent.push(text); const answer = answers[text]; if (answer) work = { text: answer.text, id: `r${sent.length}`, done: now + answer.after }; },
    conversationId: () => undefined,
    stop: () => { stops++; if (work) work.done = Infinity; work = undefined; },
  };
  return { chat, sent, stops: () => stops, time: { now: () => now, sleep: async (ms: number) => { now += ms; await Promise.resolve(); } } };
}

test("a sentence is sent once and its own answer comes back", async () => {
  const f = fakeChat({ "بدي غسالة": { text: "وجدت **3 عروض**.", after: 3000 } });
  assert.equal(await liveTurns(f.chat, f.time).turn("1", "بدي غسالة"), "وجدت 3 عروض.");
  assert.deepEqual(f.sent, ["بدي غسالة"]);
});

test("a correction waits for the search it corrects, and nothing is cancelled", async () => {
  const f = fakeChat({ "سامسونج تحت 300": { text: "وجدت 5", after: 3000 }, "خليها 250": { text: "وجدت 2", after: 1000 } });
  const turns = liveTurns(f.chat, f.time);
  const first = turns.turn("1", "سامسونج تحت 300");
  await Promise.resolve();
  const second = turns.turn("2", "خليها 250");
  assert.deepEqual([await first, await second], ["", "وجدت 2"]);
  assert.equal(f.stops(), 0);
  assert.deepEqual(f.sent, ["سامسونج تحت 300", "خليها 250"]);
});

test("the same turn delivered twice is one message", async () => {
  const f = fakeChat({ "أكد الطلب": { text: "تم", after: 500 } });
  const turns = liveTurns(f.chat, f.time);
  assert.deepEqual(await Promise.all([turns.turn("1", "أكد الطلب"), turns.turn("1", "أكد الطلب")]), ["تم", "تم"]);
  assert.deepEqual(f.sent, ["أكد الطلب"]);
});

test("prices are said as amounts, and silence draws nothing", () => {
  assert.equal(spokenMoney("السعر 1,250.000 KWD"), "السعر 1250 دينار كويتي");
  assert.equal(spokenMoney("JOD 12.50 أو 3.250 دينار، موديل 2024"), "12.5 دينار أردني أو 3.25 دينار، موديل 2024");
  assert.equal(loudness(new Uint8Array(512).fill(128)), 0);
  assert.ok(loudness(new Uint8Array(512).map((_, i) => (i % 2 ? 160 : 96))) > 0.5);
});

test("speaking again replaces the unfinished answer, which is never read", async () => {
  const f = fakeChat({ "بدي غسالة": { text: "غسالات", after: 60_000 }, "لا، ثلاجة": { text: "ثلاجات", after: 1000 } });
  const turns = liveTurns(f.chat, f.time);
  const first = turns.turn("1", "بدي غسالة");
  await Promise.resolve();
  const second = turns.turn("2", "لا، ثلاجة");
  assert.deepEqual([await first, await second], ["", "ثلاجات"]);
  assert.equal(f.stops(), 1);
  assert.deepEqual(f.sent, ["بدي غسالة", "لا، ثلاجة"]);
});

test("a message the chat did not take is said to be unsent, and the earlier answer is not repeated", async () => {
  const f = fakeChat({});
  assert.match(await liveTurns(f.chat, f.time).turn("1", "مرحبا"), /ما قدرت أرسل/u);
});

test("stop ends only the turn it names", async () => {
  const f = fakeChat({ "بدي غسالة": { text: "غسالات", after: 5000 } });
  const turns = liveTurns(f.chat, f.time);
  const running = turns.turn("1", "بدي غسالة");
  await Promise.resolve();
  turns.stop("other");
  assert.equal(f.stops(), 0);
  turns.stop("1");
  assert.equal(f.stops(), 1);
  assert.equal(await running, "");
});

test("brief answers: two sentences at most, and a question Jassim is waiting on is never lost", () => {
  assert.equal(spokenAnswer("لقيت 3 عروض. أرخصها 250 دينار.", 220), "لقيت 3 عروض. أرخصها 250 دينار.");
  const extra = "وهذه تفاصيل كثيرة عن الحالة والضمان والتوصيل. ".repeat(8);
  assert.equal(spokenAnswer(`لقيت 3 عروض. أرخصها 250 دينار. ${extra}`, 220), "لقيت 3 عروض. أرخصها 250 دينار. والباقي قدامك على الشاشة.");
  assert.equal(spokenAnswer(`لقيت 3 عروض. أرخصها 250 دينار. ${extra}بأي مدينة بدك؟`, 220), "لقيت 3 عروض. أرخصها 250 دينار. بأي مدينة بدك؟");
  const endless = spokenAnswer("كلمة ".repeat(200), 220);
  assert.ok(endless.length < 260 && endless.endsWith("كلمة والباقي قدامك على الشاشة."));
});

test("a long answer is cut at a sentence and points to the screen; a card alone is announced", () => {
  const long = spokenAnswer(Array.from({ length: 30 }, (_, i) => `هذه الجملة رقم ${i} عن العرض.`).join(" "));
  assert.ok(long.length < 460);
  assert.match(long, /عن العرض\. والباقي قدامك على الشاشة\.$/u);
  assert.equal(spokenAnswer(""), ON_SCREEN);
  assert.equal(spokenAnswer("السعر 5 د.أ"), "السعر 5 دينار");
});

test("only a finished sentence that claims nothing is said before the server has checked the answer", () => {
  assert.equal(openingSentence("أهلًا وسهلًا، تمام! خليني أساعدك"), "أهلًا وسهلًا، تمام!");
  assert.equal(openingSentence("أكيد، على راسي"), undefined, "not finished");
  for (const claim of ["السعر مناسب.", "تم الأمر.", "لقيت لك طلبك.", "أكّدت الحجز.", "أضفتها للسلة.", "هاي بخمسين دينار.", "عندي ثلاث خيارات.", "الجهاز متوفر.", "معك 20.", "Your order is paid."])
    assert.equal(openingSentence(`${claim} وبعدها كلام`), undefined, claim);
});

test("the first sentence is said early, and then only the rest of the checked answer", async () => {
  const run = async (answer: string, spoken: boolean) => {
    const f = fakeChat({ "كيفك": { text: answer, after: 3000 } });
    const early: string[] = [];
    const chat = { ...f.chat, draft: () => "أهلًا فيك! كيف" };
    const rest = await liveTurns(chat, f.time, undefined, async (_id, sentence) => { early.push(sentence); return spoken; }).turn("1", "كيفك");
    return { early, rest };
  };
  assert.deepEqual(await run("أهلًا فيك! كيف بقدر أساعدك؟", true), { early: ["أهلًا فيك!"], rest: "كيف بقدر أساعدك؟" });
  assert.deepEqual(await run("أهلًا فيك!", true), { early: ["أهلًا فيك!"], rest: "" });
  assert.equal((await run("أهلًا فيك! كيف بقدر أساعدك؟", false)).rest, "أهلًا فيك! كيف بقدر أساعدك؟", "not said: nothing is lost");
  assert.equal((await run("هذا الجواب بعد التحقق.", true)).rest, "هذا الجواب بعد التحقق.");
});

test("in a quick call a sentence that adds to an unanswered one is asked with it, at once", async () => {
  const f = fakeChat({ "بدي غسالة": { text: "غسالات", after: 60_000 }, "بدي غسالة سامسونج تحت 300": { text: "وجدت 2", after: 1000 } });
  const turns = liveTurns(f.chat, f.time, undefined, undefined, true);
  const first = turns.turn("1", "بدي غسالة");
  await Promise.resolve();
  const second = turns.turn("2", "سامسونج تحت 300");
  assert.deepEqual([await first, await second], ["", "وجدت 2"]);
  assert.deepEqual(f.sent, ["بدي غسالة", "بدي غسالة سامسونج تحت 300"]);
  assert.ok(f.time.now() < 4_000, `${f.time.now()} ms`);
});

test("in a quick call words that may change something are never sent twice", async () => {
  for (const act of ["نعم", "أضفها للسلة", "أكد الطلب", "احذف الإعلان"]) {
    const f = fakeChat({ [act]: { text: "رد", after: 60_000 }, "وكم سعرها": { text: "جواب", after: 500 } });
    const turns = liveTurns(f.chat, f.time, undefined, undefined, true);
    void turns.turn("1", act);
    await Promise.resolve();
    assert.equal(await turns.turn("2", "وكم سعرها"), "جواب");
    assert.deepEqual(f.sent, [act, "وكم سعرها"], act);
  }
});
