/**
 * Batch 2 A1/A2 — «استمع» and "send the transcript at once", without a browser or a server.
 * Run: ../../scripts/node_modules/.bin/tsx --tsconfig test/tsconfig.surfaces.json --test test/voice-output.test.tsx
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { browserSpeech, ListenButton, readVoiceAutoSend, speechLanguage, transcriptAction, VoiceAutoSendToggle, writeVoiceAutoSend } from "../src/features/ai/voice-output";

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
