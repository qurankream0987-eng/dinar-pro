/**
 * NEUTRAL IMAGE (one brain): a picture is not assumed to be a product for sale. Without words Jassim
 * asks what to do (no vision call); with a question it reads the image; listing photos only continue
 * an open draft or an explicit sale request. Local stand-in analyzer, no network, no spend.
 *
 * (Header below copied from the vision question test.) VST — a photo sent in the ONE conversation: private upload, the existing runtime searches the
 * real catalogue, labels come from persisted listings, strangers cannot use the photo, seller
 * listing photos and search photos never mix, and with no image model the turn says so honestly.
 * The analyzer is a local stand-in (no network, no spend); this is not evidence about Gemma.
 */
import { localObjectStorage } from "./local-object-storage";
import { test } from "node:test";
import assert from "node:assert/strict";
import { pool } from "@workspace/db";
import app from "../src/app";
import type { VisualAnalyzer } from "../src/ai/visual-search";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

let analyzerCalls = 0;
let mode: "phone" | "blocked" | "custom" | "throw" = "phone";
let custom: any;
app.locals.visualAnalyzer = {
  async analyze() {
    analyzerCalls++;
    if (mode === "throw") throw new Error("provider down");
    if (mode === "custom") return { status: "ANALYZED", analysis: custom };
    return mode === "blocked"
      ? { status: "BLOCKED_PROVIDER", reason: "NO_IMAGE_MODEL" }
      : { status: "ANALYZED", analysis: { isProduct: true, brand: "iPhone", model: "14 Pro", category: "هواتف", keywords: ["ايفون"], confidence: 0.9 } };
  },
} satisfies VisualAnalyzer;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;

type Actor = { id: string; cookie: string };
async function call(path: string, actor?: Actor, body?: unknown) {
  const response = await fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(actor ? { cookie: actor.cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = text; }
  return { response, data, text };
}
async function register(label: string): Promise<Actor> {
  const r = await call("/auth/register", undefined, {
    displayName: label, phoneCountryCode: "+962", phoneNumber: `79${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`,
    accountCountry: "JO", password: "visual-search-local-1", confirmPassword: "visual-search-local-1", acceptTerms: true,
  });
  assert.equal(r.response.status, 201, r.text);
  return { id: r.data.user.id, cookie: r.response.headers.getSetCookie().find((x) => x.startsWith("bdinar_session="))!.split(";")[0]! };
}
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7)]);
async function upload(actor: Actor, kind: "visual-search" | "listing-photos") {
  const ticket = await call(`/account/${kind}/upload-url`, actor, { contentType: "image/jpeg", size: JPEG.length });
  assert.equal(ticket.response.status, 200, ticket.text);
  const put = await fetch(ticket.data.uploadURL, { method: "PUT", headers: { "content-type": "image/jpeg" }, body: JPEG });
  assert.ok(put.ok);
  const done = await call(`/account/${kind}/complete`, actor, { objectPath: ticket.data.objectPath });
  assert.equal(done.response.status, 200, done.text);
  return done.data.objectPath as string;
}
async function conversation(actor: Actor) {
  const r = await call("/ai/conversations", actor, {});
  assert.ok(r.response.status < 300, r.text);
  return r.data.id as string;
}

const buyer = await register("مشتري صورة");
const stranger = await register("غريب");



const sellOf = (t: string) => t.includes('"surface":"SELL"');
await test("NI-01 one picture without words: Jassim asks, no vision call, no draft, no search", async () => {
  mode = "phone"; analyzerCalls = 0;
  const path = await upload(buyer, "visual-search"), id = await conversation(buyer);
  const r = await call(`/ai/conversations/${id}/turns`, buyer, { message: "أرفقت صورة", imageObjectPaths: [path] });
  assert.equal(r.response.status, 200, r.text);
  assert.match(r.text, /ماذا تريد أن أفعل بها/);
  assert.equal(analyzerCalls, 0);
  assert.ok(!sellOf(r.text)); assert.ok(!r.text.includes('"surface":"LISTING_RESULTS"'));
});
await test("NI-02 one picture with a question: the image is read and answered, no commerce", async () => {
  mode = "custom"; custom = { isProduct: false, keywords: [], confidence: 0.8, answer: "في الصورة جدول دراسي لأيام الأسبوع." }; analyzerCalls = 0;
  const path = await upload(buyer, "visual-search"), id = await conversation(buyer);
  const r = await call(`/ai/conversations/${id}/turns`, buyer, { message: "ماذا في هذه الصورة؟", imageObjectPaths: [path] });
  assert.equal(r.response.status, 200, r.text);
  assert.match(r.text, /جدول دراسي/); assert.equal(analyzerCalls, 1); assert.ok(!sellOf(r.text));
});
await test("NI-03 listing photos without a sale request or open draft: a question, never a draft", async () => {
  const a = await upload(buyer, "listing-photos"), b = await upload(buyer, "listing-photos"), id = await conversation(buyer);
  const r = await call(`/ai/conversations/${id}/turns`, buyer, { message: "أرفقت صورًا", imageObjectPaths: [a, b] });
  assert.equal(r.response.status, 200, r.text);
  assert.match(r.text, /ماذا تريد أن أفعل بها/); assert.ok(!r.text.includes('"draftStep"'));
});
await test("NI-04 explicit sale request with photos still opens the sale draft (commerce preserved)", async () => {
  const a = await upload(buyer, "listing-photos"), id = await conversation(buyer);
  const r = await call(`/ai/conversations/${id}/turns`, buyer, { message: "أريد انشر إعلان", imageObjectPaths: [a] });
await test("NI-05 an item described with its own price is a sale even without «أبيع»", async () => {
  const a = await upload(buyer, "listing-photos"), b = await upload(buyer, "listing-photos"), id = await conversation(buyer);
  const r = await call(`/ai/conversations/${id}/turns`, buyer, { message: "آيفون 15 برو 256 جيجا مستعمل نظيف، السعر 430 دينار، الكمية 1، موجود بعمان", imageObjectPaths: [a, b] });
  assert.equal(r.response.status, 200, r.text);
  assert.ok(sellOf(r.text), r.text.slice(0, 400)); assert.doesNotMatch(r.text, /ماذا تريد أن أفعل بها/);
});
await test("NI-06 a question about a price with photos is not a sale: Jassim asks first", async () => {
  const a = await upload(buyer, "listing-photos"), id = await conversation(buyer);
  const r = await call(`/ai/conversations/${id}/turns`, buyer, { message: "وجدته بـ 30 دينار، هل هو سعر جيد؟", imageObjectPaths: [a] });
  assert.equal(r.response.status, 200, r.text);
  assert.ok(!r.text.includes('"draftStep"'), r.text.slice(0, 400));
});

  assert.equal(r.response.status, 200, r.text);
  assert.ok(sellOf(r.text), r.text.slice(0, 400));
  const b = await upload(buyer, "listing-photos");
  const more = await call(`/ai/conversations/${id}/turns`, buyer, { message: "أرفقت صورًا", imageObjectPaths: [b] });
  assert.equal(more.response.status, 200, more.text);
  assert.ok(sellOf(more.text), "photos continue the open draft"); assert.doesNotMatch(more.text, /ماذا تريد أن أفعل بها/);
});
server.close();await localObjectStorage?.close?.();await pool.end();
