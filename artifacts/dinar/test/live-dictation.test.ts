import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { canDictateLive, LiveDictation } from "../src/features/ai/live-dictation";

const real = globalThis.fetch;
afterEach(() => { globalThis.fetch = real; });
const serve = (answers: Array<[number, unknown]>) => {
  const seen: string[] = [];
  globalThis.fetch = (async (url: string) => { seen.push(url); const [status, body] = answers.shift()!; return new Response(JSON.stringify(body), { status }); }) as typeof fetch;
  return seen;
};
const sound = new Blob([new Uint8Array([1])]);
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test("words appear while speaking and the last call returns the whole text", async () => {
  const seen = serve([[200, { id: "a", text: "" }], [200, { id: "a", text: "بدي" }], [200, { id: "a", text: "بدي غسالة" }]]);
  const shown: string[] = [];
  const live = new LiveDictation("audio/webm;codecs=opus", (text) => shown.push(text));
  live.add(sound); await tick(); live.add(sound); await tick();
  assert.equal(await live.finish(), "بدي غسالة");
  assert.deepEqual(shown, ["بدي"]);
  assert.deepEqual(seen, ["/api/ai/voice-dictation?", "/api/ai/voice-dictation?id=a", "/api/ai/voice-dictation?id=a&last=1"]);
});

test("a failure or a dropped recording writes nothing and hands over to the usual way", async () => {
  serve([[200, { id: "a", text: "" }], [503, {}]]);
  const shown: string[] = [];
  const live = new LiveDictation("audio/webm", (text) => shown.push(text));
  live.add(sound); await tick(); live.add(sound); await tick();
  assert.equal(await live.finish(), undefined);
  assert.deepEqual(shown, []);
  serve([[200, { id: "b", text: "كلام" }]]);
  const dropped = new LiveDictation("audio/webm", (text) => shown.push(text));
  dropped.add(sound); dropped.cancel(); await tick();
  assert.deepEqual(shown, []);
});

test("Safari's mp4 is not sent in pieces, and a server that has it off is asked once", async () => {
  assert.equal(canDictateLive("audio/mp4"), false);
  assert.equal(canDictateLive("audio/webm;codecs=opus"), true);
  const seen = serve([[404, {}], [404, {}]]);
  for (let i = 0; i < 2; i += 1) { const live = new LiveDictation("audio/webm", () => {}); live.add(sound); await tick(); assert.equal(await live.finish(), undefined); }
  assert.equal(seen.length, 1);
});
