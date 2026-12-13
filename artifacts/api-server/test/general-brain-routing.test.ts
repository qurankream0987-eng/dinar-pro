/**
 * GENERAL-BRAIN — one brain, many capabilities. Jassim is a general assistant first; commerce is
 * a set of tools it uses when the task needs it. Scripted gateway over real HTTP, PostgreSQL and
 * the production turn runtime (LEGACY routing, unchanged). Proves routing only, not live language.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, markets, pool } from "@workspace/db";
import app from "../src/app";
import { AIProviderError, type ConversationModelGateway } from "../src/ai/model-gateway";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { uploadListingPhoto } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_AI_FOUNDATION");
const run = `ن${randomUUID().replaceAll("-", "").replace(/\d/g, "").slice(0, 5)}`;

let calls = 0;
let unavailable = false;
let toolFeedback = "";
const gateway: ConversationModelGateway = {
  async proposeToolCall(messages, tools) {
    calls++;
    if (unavailable) throw new AIProviderError("OPENAI", "UNAVAILABLE", "scripted");
    const user = messages.map((m) => String(m.content ?? "")).join("\n");
    const ran = /"tool"\s*:\s*"searchBusinesses"/u.test(user);
    if (ran) toolFeedback = "searchBusinesses";
    // The brain chooses the supplier tool for a supplier question (one brain, many tools).
    if (user.includes("موردين لمطعمي") && !ran)
      return { id: "scripted-tool", name: "searchBusinesses", arguments: JSON.stringify({ query: "مورد مواد غذائية", kind: "COMPANY" }) };
    return {
      id: "scripted",
      name: "dinarConversationTurn",
      arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.8, conversationalReply: "MODEL_REPLY" }),
    };
  },
};
app.locals.conversationModelGateway = gateway;
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  const response = await fetch(`${origin}/api${path}`, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const text = await response.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = undefined; }
  return { status: response.status, data, text, cookie: response.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
let phone = 0;
async function register(name: string) {
  const number = `78${String((Date.now() + 7919 * phone++) % 10_000_000).padStart(7, "0")}`;
  const password = "general-brain-password-1";
  const created = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber: number, accountCountry: "JO", password, confirmPassword: password, acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  return { cookie: created.cookie, id: created.data.user.id as string };
}
const seller = await register("بائع العقل العام");
const created = await request("/listings", "POST", {
  title: `جوال بكسل ${run}`, description: `جوال بكسل ${run} بحالة جيدة`, category: "إلكترونيات", categoryId: "electronics",
  area: "خلدا", city: "عمان", attributes: { condition: "مستعمل" }, unitPrice: "180", inventoryMode: "LIMITED", availableQuantity: 3,
  fulfilmentType: "PICKUP", pricingMode: "FIXED", imageUrl: await uploadListingPhoto(`${origin}/api`, seller.cookie),
  contactSharing: { phone: true, whatsapp: false }, imageUrls: [], clientRequestId: randomUUID(),
}, seller.cookie);
assert.equal(created.status, 201, created.text);
const pixelId = created.data.id as string;

type Reply = { status: number; body: string; surface?: string; listingIds: string[]; error?: string; raw: string };
const asker = await register("سائل العقل العام");
async function say(message: string): Promise<Reply> {
  const user = asker;
  const conv = (await request("/ai/conversations", "POST", {}, user.cookie)).data.id as string;
  calls = 0;
  const response = await fetch(`${origin}/api/ai/conversations/${conv}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: user.cookie, origin },
    body: JSON.stringify({ message, clientMessageId: randomUUID() }),
  });
  const events = (await response.text()).split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => { try { return JSON.parse(l.slice(5)); } catch { return {}; } });
  const complete = events.find((e: any) => e.type === "complete");
  const failed = events.find((e: any) => e.type === "error");
  const blocks = complete?.assistantMessage?.blocks ?? [];
  const payload = blocks.find((b: any) => b.payload?.surface)?.payload ?? {};
  const blocksJson = JSON.stringify(blocks);
  return { status: response.status, body: String(complete?.assistantMessage?.body ?? ""), surface: payload.surface, listingIds: blocksJson.includes(pixelId) ? [pixelId] : [], error: failed?.code, raw: JSON.stringify(complete ?? {}) };
}
const EMPTY_CATALOG = /لم أجد عروض/u;
const rows: Array<Record<string, unknown>> = [];
const record = (group: string, message: string, reply: Reply) =>
  rows.push({ group, message, model: calls > 0, surface: reply.surface ?? "-", empty: EMPTY_CATALOG.test(reply.body), error: reply.error ?? "-" });

// The five messages from the 22-message run that became empty catalog searches, plus the
// general capabilities the owner named: maths, code, knowledge and business planning.
const GENERAL = [
  "بدي أطبخ عشا سريع",
  "أريد زيادة مبيعات متجري",
  "أريد تجهيز مكتبي للعمل من المنزل",
  "أريد هدية لأخي",
  "ارني تجار الجملة المناسبين لمطعمي",
  "اكتب دالة بايثون تعكس نصًا",
  "ما هي عاصمة اليابان؟",
  "ضع لي خطة تسويق لمطعم صغير",
  "أحتاج أتعلم البرمجة من الصفر",
];

test("GB-01 general requests reach Jassim's brain and never become an empty catalog search", async () => {
  for (const message of GENERAL) {
    const reply = await say(message);
    record("general", message, reply);
    assert.equal(reply.status, 200, message);
    assert.ok(calls > 0, `the brain was not consulted: ${message} → ${reply.body.slice(0, 80)}`);
    assert.ok(!EMPTY_CATALOG.test(reply.body), `answered with an empty catalog search: ${message}`);
    assert.equal(reply.body, "MODEL_REPLY", message);
  }
});

test("GB-01b maths is answered by Jassim's own calculator, not by the market", async () => {
  const reply = await say("كم ناتج 17 ضرب 23؟");
  record("general", "كم ناتج 17 ضرب 23؟", reply);
  assert.match(reply.body, /391/u);
  assert.ok(!EMPTY_CATALOG.test(reply.body));
});

test("GB-02 explicit commerce still uses the marketplace tool", async () => {
  for (const message of [`ابحث عن جوال بكسل ${run}`, `أريد جوال بكسل ${run}`, `عندكم جوال بكسل ${run}؟`]) {
    const reply = await say(message);
    record("commerce", message, reply);
    assert.equal(reply.status, 200, message);
    assert.ok(reply.listingIds.includes(pixelId), `marketplace search lost: ${message} → ${reply.body.slice(0, 80)}`);
  }
});

test("GB-03 an explicit search that finds nothing keeps its honest empty answer", async () => {
  const message = `ابحث عن ثلاجة ${run}`;
  const reply = await say(message);
  record("explicit-empty", message, reply);
  assert.equal(reply.status, 200);
  assert.ok(EMPTY_CATALOG.test(reply.body), reply.body);
  assert.equal(calls, 0, "the model must not stand in for missing listings");
});

test("GB-04 without a model a general request is told so, never «no listings found»", async () => {
  unavailable = true;
  try {
    for (const message of ["بدي أطبخ عشا سريع", "أريد زيادة مبيعات متجري"]) {
      const reply = await say(message);
      record("no-model", message, reply);
      assert.ok(!EMPTY_CATALOG.test(reply.body), `${message} → ${reply.body}`);
    }
  } finally {
    unavailable = false;
  }
});

test("GB-05 a closed market does not stop general conversation", async () => {
  const [jo] = await db.select().from(markets).where(eq(markets.id, "JO"));
  await db.update(markets).set({ isActive: false }).where(eq(markets.id, "JO"));
  try {
    for (const message of ["ما هي عاصمة اليابان؟", "بدي أطبخ عشا سريع", `أريد جوال بكسل ${run}`, `ابحث عن جوال بكسل ${run}`]) {
      const reply = await say(message);
      record("market-closed", message, reply);
      assert.equal(reply.status, 200, message);
      assert.equal(reply.error, undefined, `${message} failed: ${reply.error}`);
      assert.ok(reply.body.length > 0, message);
      assert.equal(reply.listingIds.length, 0, "a closed market shows no listings");
    }
    const general = rows.filter((row) => row.group === "market-closed").slice(0, 2);
    assert.ok(general.every((row) => row.model), "general questions reach the brain in a closed market");
  } finally {
    await db.update(markets).set({ isActive: jo!.isActive }).where(eq(markets.id, "JO"));
  }
});

test("GB-06 a supplier question reaches the brain, which uses the supplier tool", async () => {
  toolFeedback = "";
  const message = "أبحث عن موردين لمطعمي";
  const reply = await say(message);
  record("supplier-tool", message, reply);
  assert.equal(reply.status, 200);
  assert.ok(calls >= 2, "the brain read the tool result and answered");
  assert.match(toolFeedback, /searchBusinesses/u, "the supplier tool ran");
  assert.ok(!EMPTY_CATALOG.test(reply.body));
});

after(async () => {
  console.log(`GENERAL_BRAIN ${JSON.stringify(rows)}`);
  server.close();
  await pool.end();
});
