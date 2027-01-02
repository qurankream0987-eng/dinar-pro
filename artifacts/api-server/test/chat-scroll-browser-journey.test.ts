/**
 * The thread follows the text while a long answer is written, in a real browser over the real API. Scripted: the
 * model gateway (it writes slowly, as a provider does) and the sponsored card the browser is given.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pool } from "@workspace/db";
import app from "../src/app";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import { currentReplyDraftSink } from "../src/ai/reply-draft-stream";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const LONG = Array.from({ length: 24 }, (_, i) => `الفقرة ${i + 1}: تبدأ المكتبة الصغيرة بركن هادئ وضوء جيد ورفوف قريبة من اليد، ثم تكبر مع الأيام.`).join("\n\n");
app.locals.conversationModelGateway = {
  providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fx/slow-writer" },
  async proposeToolCall(messages) {
    const last = String(messages.filter((m) => m.role === "user").at(-1)?.content ?? "");
    const reply = last.includes("باختصار") ? "ركن هادئ وضوء جيد يكفيان." : LONG;
    const sink = currentReplyDraftSink();
    if (sink) for (let end = 40; end < reply.length; end += 40) { sink(reply.slice(0, end)); await new Promise((done) => setTimeout(done, 70)); }
    return { id: "a", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: reply }), usage: { inputTokens: 100, outputTokens: 20 } } as any;
  },
} as ConversationModelGateway;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => { server.close(); await pool.end(); });

test("the thread goes down with the text as it is written, and leaves a reader who moved up where they are", { timeout: 300_000 }, async () => {
  const password = "scrolling-password-1";
  const response = await fetch(`${origin}/api/auth/register`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ displayName: "قارئ الرد", phoneCountryCode: "+962", phoneNumber: `79${(Date.now() % 10_000_000).toString().padStart(7, "0")}`, accountCountry: "JO", password, confirmPassword: password, acceptTerms: true }) });
  assert.equal(response.status, 201, await response.text());
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith("bdinar_session="))!.split(";")[0]!;
  const web = await startDinarBrowserTestWeb(origin);
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [`${process.cwd()}/../dinar/test/chat-scroll-ui.mjs`], {
      cwd: `${process.cwd()}/../dinar`, env: { ...process.env, SCROLL_WEB: web.baseUrl, SCROLL_COOKIE: cookie, ...(process.env.DINAR_BROWSER_EVIDENCE_DIR ? { SCROLL_SHOTS: process.env.DINAR_BROWSER_EVIDENCE_DIR } : {}) }, maxBuffer: 4_000_000,
    }).catch((error) => { throw new Error(`${error.stdout ?? ""}\n${error.stderr ?? error.message}`); });
    console.log(stdout);
  } finally { await web.stop(); }
});
