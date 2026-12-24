/**
 * Batch 2 A1/A2 — «استمع» and "send the transcript at once", without a browser or a server.
 * Run: ../../scripts/node_modules/.bin/tsx --tsconfig test/tsconfig.surfaces.json --test test/voice-output.test.tsx
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { browserSpeech, ListenButton, noteSpokenTurn, readAloud, readVoiceAutoSend, readVoiceReplies, speakableText, speechLanguage, speechSegments, takeSpokenTurn, transcriptAction, VoiceAutoSendToggle, writeVoiceAutoSend, writeVoiceReplies } from "../src/features/ai/voice-output";

function fakeHost() {
  const spoken: Array<{ text: string; lang: string }> = [];
  let cancels = 0;
  class Utterance {
    lang = "";
    onend: (() => void) | null = null;
    onerror: (() => void) | null = null;
    constructor(public text: string) {}
  }
  const host = {
    speechSynthesis: { speak: (u: Utterance) => spoken.push({ text: u.text, lang: u.lang }), cancel: () => { cancels++; } },
    SpeechSynthesisUtterance: Utterance,
  };
  return { host, spoken, cancels: () => cancels };
}

test("A1: speech is offered only where the browser has it", () => {
  assert.equal(browserSpeech(undefined), undefined);
  assert.equal(browserSpeech({}), undefined, "no speechSynthesis → no button");
  assert.equal(browserSpeech({ speechSynthesis: { speak() {}, cancel() {} } }), undefined, "no utterance constructor → no button");
  assert.ok(browserSpeech(fakeHost().host as any));
});

test("A1: reads the given text in its language on the device, and stops", () => {
  const fake = fakeHost();
  const speech = browserSpeech(fake.host as any)!;
  let done = 0;
  speech.speak("وجدت 3 عروض", () => done++);
  speech.speak("Found 3 offers", () => done++);
  assert.deepEqual(fake.spoken, [{ text: "وجدت 3 عروض", lang: "ar" }, { text: "Found 3 offers", lang: "en" }]);
  speech.stop();
  assert.equal(fake.cancels(), 3, "each speak cancels the previous one; stop cancels");
  assert.equal(speechLanguage("مرحبا hi"), "ar");
});

test("A1: the button renders with speech and is absent without it", () => {
  const speech = browserSpeech(fakeHost().host as any)!;
  const html = renderToStaticMarkup(<ListenButton text="مرحبا" speech={speech} />);
  assert.match(html, /data-testid="button-listen-message"/);
  assert.match(html, /aria-label="استمع"/);
  assert.equal(renderToStaticMarkup(<ListenButton text="مرحبا" speech={undefined} />), "");
  assert.equal(renderToStaticMarkup(<ListenButton text="   " speech={speech} />), "", "nothing to read → no button");
});

test("A2: off by default; sends only when chosen and the chat can send", () => {
  const data = new Map<string, string>();
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  assert.equal(readVoiceAutoSend(store), false, "default is today's behaviour: review first");
  writeVoiceAutoSend(true, store);
  assert.equal(readVoiceAutoSend(store), true);
  assert.equal(readVoiceAutoSend({ getItem() { throw new Error("blocked"); }, setItem() {} }), false);
  assert.equal(transcriptAction({ autoSend: false, transcript: "أبي جوال", busy: false, offline: false }), "REVIEW");
  assert.equal(transcriptAction({ autoSend: true, transcript: "أبي جوال", busy: false, offline: false }), "SEND");
  assert.equal(transcriptAction({ autoSend: true, transcript: "  ", busy: false, offline: false }), "REVIEW");
  assert.equal(transcriptAction({ autoSend: true, transcript: "أبي جوال", busy: true, offline: false }), "REVIEW");
  assert.equal(transcriptAction({ autoSend: true, transcript: "أبي جوال", busy: false, offline: true }), "REVIEW");
  const html = renderToStaticMarkup(<VoiceAutoSendToggle checked={false} onChange={() => {}} />);
  assert.match(html, /أرسل النص المحوّل فورًا/);
  assert.doesNotMatch(html, /checked=""/);
});

// ---------------------------------------------------------------- step 3: server voice
const blob = (text: string) => new Blob([text]);
const control = () => { let stopped = false; const stops: Array<() => void> = []; return { c: { stopped: () => stopped, onStop: (f: () => void) => stops.push(f) }, stop: () => { stopped = true; stops.forEach((f) => f()); } }; };
const player = (played: string[]) => ((clip: Blob) => ({ done: clip.text().then((t) => { played.push(t); }), stop() {} }));

test("V1: Arabic is read by the server voice segment by segment; the device voice is not used", async () => {
  const { host, spoken } = fakeHost();
  const asked: string[] = [];
  const played: string[] = [];
  const server = { config: async () => ({ engine: "GROQ", maxChars: 20 }), speak: async (t: string) => { asked.push(t); return blob(t); } };
  const text = "مرحبا بك. هذه جملة ثانية أطول قليلا من الحد.";
  assert.equal(await readAloud({ text, speech: browserSpeech(host as any), server, play: player(played), control: control().c }), "SERVER");
  assert.ok(asked.length >= 2 && asked.every((s) => s.length <= 20));
  assert.deepEqual(played, asked);
  assert.equal(spoken.length, 0);
});

test("V2: BROWSER engine, English text, a failing config or a failed segment fall back to the device voice", async () => {
  const run = async (server: any, text = "مرحبا بك. جملة ثانية هنا.") => {
    const { host, spoken } = fakeHost();
    const result = readAloud({ text, speech: browserSpeech(host as any), server, play: player([]), control: control().c });
    await new Promise((r) => setTimeout(r, 0));
    return { result, spoken };
  };
  assert.equal((await run({ config: async () => ({ engine: "BROWSER", maxChars: 0 }), speak: async () => blob("x") })).spoken.length, 1);
  assert.equal((await run({ config: async () => { throw new Error("401"); }, speak: async () => blob("x") })).spoken.length, 1);
  const english = await run({ config: async () => ({ engine: "GROQ", maxChars: 200 }), speak: async () => { throw new Error("must not be asked"); } }, "Hello there");
  assert.equal(english.spoken[0]?.lang, "en");
  let calls = 0;
  const failing = await run({ config: async () => ({ engine: "GROQ", maxChars: 12 }), speak: async (t: string) => { if (++calls > 1) throw new Error("429"); return blob(t); } });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(failing.spoken.length, 1, "the rest is read by the device");
  assert.ok(failing.spoken[0]!.text.length > 0);
});

test("V3: stopping halts the server reading before the next segment", async () => {
  const ctl = control();
  const asked: string[] = [];
  const server = { config: async () => ({ engine: "PIPER", maxChars: 10 }), speak: async (t: string) => { asked.push(t); ctl.stop(); return blob(t); } };
  assert.equal(await readAloud({ text: "واحد اثنان ثلاثة أربعة خمسة ستة سبعة", server, play: player([]), control: ctl.c }), "SERVER");
  assert.equal(asked.length, 1);
});

test("V4: segments never exceed the limit and keep every word", () => {
  const text = "هذا نص طويل جدا يحتوي على كلمات كثيرة، ويجب أن يقسم بدقة! هل ينجح التقسيم؟ نعم.";
  const parts = speechSegments(text, 25);
  assert.ok(parts.every((p) => p.length <= 25));
  assert.equal(parts.join(" ").replace(/\s+/g, " "), text);
});

test("V5: only the words are read: no Markdown, code, links or emoji; short currency marks are said in full", () => {
  assert.equal(speakableText("### الخلاصة\n- **آيفون 13** بسعر 250 د.أ 🎉\n1. راجع [العرض](https://x.example/a)"), "الخلاصة\nآيفون 13 بسعر 250 دينار\n1. راجع العرض");
  assert.equal(speakableText("| المنتج | السعر |\n|---|---|\n| غسالة | 90 |"), "المنتج ، السعر\nغسالة ، 90");
  assert.equal(speakableText("انظر https://example.com/a?b=1 الآن"), "انظر رابط الآن");
  assert.equal(speakableText("```ts\nconst a = 1;\n```"), "", "a reply that is only code has no listen button");
  assert.equal(speakableText("السعر 12.5 دينار، والموعد 10-12."), "السعر 12.5 دينار، والموعد 10-12.", "ordinary text is unchanged");
});

test("V6: a spoken message's reply is read once, only if chosen, and the note lapses", () => {
  const data = new Map<string, string>();
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  assert.equal(readVoiceReplies(store), false, "off by default");
  writeVoiceReplies(true, store);
  assert.deepEqual([readVoiceReplies(store), readVoiceAutoSend(store)], [true, false], "the two choices are separate");
  assert.equal(takeSpokenTurn(), false, "nothing was spoken");
  noteSpokenTurn(1_000);
  assert.deepEqual([takeSpokenTurn(2_000), takeSpokenTurn(2_000)], [true, false], "taken once");
  noteSpokenTurn(1_000);
  assert.equal(takeSpokenTurn(1_000 + 3 * 60_000), false);
});
