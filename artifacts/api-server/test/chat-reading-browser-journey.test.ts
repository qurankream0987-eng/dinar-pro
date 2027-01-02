/**
 * Reading an answer while it is written, in a real browser over the real API. Scripted: the model gateway
 * (it writes slowly, as a provider does); no provider call.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { pool } from "@workspace/db";
import app from "../src/app";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import { currentReplyDraftSink } from "../src/ai/reply-draft-stream";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const run = `م${randomUUID().replace(/[^a-f]/gu, "").slice(0, 4)}`;
const ADVICE = Array.from({ length: 14 }, (_, i) => `الفقرة ${i + 1}: للسفر تكفي كاميرا خفيفة ببطارية تدوم يومًا كاملًا، فجرّب العدسة والشاشة قبل الشراء.`).join("\n\n");
app.locals.conversationModelGateway = {
  providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fx/slow-writer" },
  async proposeToolCall(messages) {
    const all = JSON.stringify(messages);
    const last = String(messages.filter((m) => m.role === "user").at(-1)?.content ?? "");
    const usage = { inputTokens: 100, outputTokens: 20 };
    if (last.includes(`كاميرا ${run}`) && !all.includes("السفر ٧"))
      return { id: "s", name: "searchListings", arguments: JSON.stringify({ query: `كاميرا ${run}` }), usage } as any;
    const sink = currentReplyDraftSink();
    if (sink)
      for (let end = 40; end < ADVICE.length; end += 40) {
        sink(ADVICE.slice(0, end));
        await new Promise((done) => setTimeout(done, 60));
      }
    return { id: "a", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: ADVICE }), usage } as any;
  },
} as ConversationModelGateway;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => { server.close(); await pool.end(); });

async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(`${origin}/api${path}`, { method, headers: { ...(body !== undefined ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await response.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = undefined; }
  return { status: response.status, data, text, cookie: response.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
let phone = 0;
async function register(displayName: string) {
  const phoneNumber = `79${((Date.now() + 7919 * phone++) % 1_000_000).toString().padStart(6, "0")}${phone % 10}`;
  const password = "reading-password-1";
  const created = await request("/auth/register", "POST", { displayName, phoneCountryCode: "+962", phoneNumber, accountCountry: "JO", password, confirmPassword: password, acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  return { cookie: created.cookie, id: created.data.user.id as string };
}

test("an answer is read while it is written, by a member and by a visitor", { timeout: 300_000 }, async () => {
  const seller = await register("بائع الكاميرا");
  const buyer = await register("مشتري الكاميرا");
  const created = await request("/listings", "POST", {
    title: `كاميرا ${run} السفر ٧`, description: "كاميرا سفر خفيفة بحالة ممتازة", category: "إلكترونيات", categoryId: "electronics", area: "خلدا", city: "عمان",
    imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, inventoryMode: "LIMITED", availableQuantity: 1, fulfilmentType: "PICKUP",
    pricingMode: "FIXED", clientRequestId: randomUUID(), attributes: { condition: "مستعمل" }, unitPrice: "120",
  }, seller.cookie);
  assert.equal(created.status, 201, created.text);
  const web = await startDinarBrowserTestWeb(origin);
  try {
    const { stdout } = await promisify(execFile)(process.execPath, [`${process.cwd()}/../dinar/test/chat-reading-ui.mjs`], {
      cwd: `${process.cwd()}/../dinar`,
      env: { ...process.env, READ_WEB: web.baseUrl, READ_API: origin, READ_COOKIE: buyer.cookie, READ_WORD: run },
      maxBuffer: 4_000_000,
    }).catch((error) => { throw new Error(`${error.stdout ?? ""}\n${error.stderr ?? error.message}`); });
    console.log(stdout);
  } finally { await web.stop(); }
});
