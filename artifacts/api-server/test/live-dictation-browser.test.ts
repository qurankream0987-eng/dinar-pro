/** Live dictation in the built page with Chromium's fake microphone; Deepgram is a local stand-in (no network, no spend). */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { readFile, unlink } from "node:fs/promises";
import { promisify } from "node:util";
import { pool } from "@workspace/db";
import app from "../src/app";
import { VOICE_NOTICE_VERSION } from "../src/lib/voice-consent";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
Object.assign(process.env, { DINAR_AI_CHAT: "true", DINAR_STT_ENGINE: "DEEPGRAM", DEEPGRAM_API_KEY: "stand-in", DINAR_LIVE_DICTATION: "true" });
delete process.env.BDINAR_BLOCK_MODEL_CALLS;

/** Hears one more word every second piece. */
class Deepgram extends EventTarget {
  readyState = 1;
  pieces = 0;
  constructor() { super(); setTimeout(() => this.dispatchEvent(new Event("open")), 1); }
  say(event: unknown) { this.dispatchEvent(Object.assign(new Event("message"), { data: JSON.stringify(event) })); }
  words(transcript: string, is_final: boolean) { this.say({ type: "Results", is_final, start: 0, duration: 1, channel: { alternatives: [{ transcript }] } }); }
  send(data: unknown) {
    if (typeof data === "string") { this.words("مستعملة", true); this.say({ type: "Metadata", duration: 2 }); return; }
    this.pieces += 1;
    if (this.pieces === 1) this.words("بدي", false);
    if (this.pieces === 4) this.words("بدي غسالة", true);
  }
  close() { this.readyState = 3; }
}
(globalThis as any).WebSocket = Deepgram;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => { server.close(); await pool.end(); });

test("LDB words are written while the user speaks", async () => {
  const headers = { "content-type": "application/json", origin };
  const password = `Dictation-${randomUUID().slice(0, 8)}!`;
  const made = await fetch(`${origin}/api/auth/register`, { method: "POST", headers, body: JSON.stringify({ displayName: "مستخدم الصوت", phoneCountryCode: "+962", phoneNumber: `79${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`, accountCountry: "JO", password, confirmPassword: password, acceptTerms: true }) });
  assert.equal(made.status, 201, await made.text());
  const cookie = made.headers.getSetCookie().find((value) => value.startsWith("bdinar_session="))!.split(";")[0]!;
  await fetch(`${origin}/api/ai/voice-consent`, { method: "PUT", headers: { ...headers, cookie }, body: JSON.stringify({ granted: true, version: VOICE_NOTICE_VERSION }) });
  const web = await startDinarBrowserTestWeb(origin);
  const resultPath = `/tmp/dinar-live-dictation-${randomUUID()}.json`;
  try {
    await promisify(execFile)(process.execPath, [`${process.cwd()}/../dinar/test/live-dictation-ui.mjs`], { cwd: `${process.cwd()}/../dinar`, env: { ...process.env, LD_WEB_BASE: web.baseUrl, LD_API_ORIGIN: origin, LD_COOKIE: cookie, LD_RESULT_PATH: resultPath }, timeout: 240_000 });
  } finally {
    await web.stop();
  }
  const report = JSON.parse(await readFile(resultPath, "utf8"));
  await unlink(resultPath);
  assert.equal(report.failure, undefined, report.failure);
  assert.equal(report.checks.length, 4);
  assert.deepEqual([report.pageErrors, report.externalRequests], [[], []]);
});
