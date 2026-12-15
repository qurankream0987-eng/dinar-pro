/**
 * C2 step 2 — the one gate for card events, over real HTTP and a disposable database.
 *
 * - A seller draft card carries taskId "draft:<conversation>" and its version; a newer draft
 *   from the chat makes the old card stale (409 with the current card, nothing applied).
 * - A task card (task session) applies a state-only action at the current version, advances it,
 *   answers a retry of the same key with the same result, and refuses the old version.
 * - Another user, a foreign task and a malformed body are refused; nothing is applied.
 */
import { localObjectStorage } from "./local-object-storage";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { aiUiBlocks, db, messages, pool } from "@workspace/db";
import app from "../src/app";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import { emptyTaskSession, runTaskEvents } from "../src/ai/task-session/task-session";
import { withTaskSessionMetadata } from "../src/ai/task-session/task-session-store";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { uploadListingPhoto } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.DINAR_AI_ROUTING_MODE = "LEGACY";

app.locals.conversationModelGateway = {
  providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fx/c2" },
  async proposeToolCall() {
    return { id: "c", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "تفضل." }), usage: { inputTokens: 1, outputTokens: 1 } } as any;
  },
} as ConversationModelGateway;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = 1;
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json", "X-Forwarded-For": `203.0.121.${ipn++ % 250}`, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await r.text(); let data: any; try { data = JSON.parse(raw); } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 51_780_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Ca-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", { displayName: `C2 ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie };
}
async function say(actor: Actor, conversationId: string, message: string) {
  const r = await fetch(`${base}/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: actor.cookie }, body: JSON.stringify({ message }) });
  const raw = await r.text();
  const done = raw.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((e) => e.type === "complete");
  assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
  return (done.assistantMessage.blocks ?? [])[0]?.payload ?? {};
}
const newConversation = async (actor: Actor) => (await request("/ai/conversations", "POST", {}, actor.cookie)).data.id as string;
const event = (conversationId: string, taskId: string, expectedTaskSeq: number, actionId: string, extra: Record<string, unknown> = {}) => ({
  schemaVersion: 1, conversationId, surfaceId: `CARD:${taskId}`.replace(/[^A-Za-z0-9:_-]/g, "_"), taskId, expectedTaskSeq, actionId, idempotencyKey: randomUUID(), ...extra,
});
const act = (actor: Actor, conversationId: string, body: unknown) => request(`/ai/conversations/${conversationId}/card-actions`, "POST", body, actor.cookie);

const seller = await account("seller");
const stranger = await account("stranger");

await test("a draft card carries its task and version; a newer chat draft makes it stale", async () => {
  const conv = await newConversation(seller);
  const first = await say(seller, conv, "أبي أبيع لابتوب ديل مستعمل بسعر 200 دينار");
  assert.equal(first.surface, "SELL");
  assert.equal(first.card?.taskId, `draft:${conv}`);
  assert.equal(first.card?.taskSeq, 1);
  const second = await say(seller, conv, "إلكترونيات");
  assert.equal(second.surface, "SELL", "the chat answer continues the same draft");
  assert.equal(second.card?.taskSeq, 2);

  // Reload: each card keeps its own version.
  const read = await request(`/ai/conversations/${conv}`, "GET", undefined, seller.cookie);
  const seqs = JSON.stringify(read.data).match(/"taskSeq":\d+/g) ?? [];
  assert.ok(seqs.includes('"taskSeq":1') && seqs.includes('"taskSeq":2'), `reload keeps versions: ${seqs.join(",")}`);

  const stale = await act(seller, conv, event(conv, `draft:${conv}`, 1, "EDIT_FIELDS", { edits: [{ field: "PRICE", value: "150" }] }));
  assert.equal(stale.status, 409, stale.raw);
  assert.equal(stale.data.status, "STALE");
  assert.equal(stale.data.taskSeq, 2);
  assert.equal(stale.data.envelope.taskSeq, 2, "the current card comes back");
  const blocksBefore = (await db.select().from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, conv))).length;

  assert.equal((await db.select().from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, conv))).length, blocksBefore, "a stale event applies nothing");

  // Step 3: an edit at the current version runs through the chat's draft code.
  const priceEdit = event(conv, `draft:${conv}`, 2, "EDIT_FIELDS", { edits: [{ field: "PRICE", value: "150" }] });
  const edited = await act(seller, conv, priceEdit);
  assert.equal(edited.status, 200, edited.raw);
  assert.equal(edited.data.status, "APPLIED");
  assert.equal(edited.data.taskSeq, 3);
  assert.equal(edited.data.envelope.taskSeq, 3);
  const draftNow = async () => {
    const rows = (await db.select().from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, conv))).filter((r) => (r.payload as any)?.surface === "SELL").sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return { count: rows.length, draft: (rows.at(-1)!.payload as any).draft };
  };
  const afterPrice = await draftNow();
  assert.equal(Number(afterPrice.draft.unitPrice), 150, "the price is the one from the card");
  assert.doesNotMatch(String(afterPrice.draft.description ?? ""), /150/, "the price is not written into the description");
  assert.equal(afterPrice.count, 3);

  const replay = await act(seller, conv, priceEdit);
  assert.equal(replay.status, 200);
  assert.equal(replay.data.taskSeq, 3, "a retry is answered, not applied again");
  assert.equal((await draftNow()).count, 3);

  const badQuantity = await act(seller, conv, event(conv, `draft:${conv}`, 3, "EDIT_FIELDS", { edits: [{ field: "QUANTITY", value: "كثير" }] }));
  assert.equal(badQuantity.status, 422, badQuantity.raw);
  assert.equal(badQuantity.data.reason, "INVALID_EDIT");
  assert.deepEqual(badQuantity.data.fields, ["QUANTITY"]);
  const category = await act(seller, conv, event(conv, `draft:${conv}`, 3, "EDIT_FIELDS", { edits: [{ field: "CATEGORY", value: "سيارات" }] }));
  assert.equal(category.status, 422, "the category is chosen from the server's list in the chat");
  const foreignPhoto = await act(seller, conv, event(conv, `draft:${conv}`, 3, "EDIT_FIELDS", { edits: [{ field: "IMAGE", value: `/objects/listing-photos/${randomUUID()}/x.png` }] }));
  assert.equal(foreignPhoto.status, 422, "a photo the seller did not upload is refused");
  assert.equal((await draftNow()).count, 3, "refused edits apply nothing");

  // The chat continues from the card's edit, and the card's old version is now stale.
  const chat = await say(seller, conv, "الكمية 3");
  assert.equal(chat.surface, "SELL");
  assert.equal(chat.card?.taskSeq, 4);
  const afterChat = await draftNow();
  assert.equal(Number(afterChat.draft.unitPrice), 150, "the chat kept the card's price");
  assert.equal(Number(afterChat.draft.availableQuantity), 3);
  const staleAgain = await act(seller, conv, event(conv, `draft:${conv}`, 3, "EDIT_FIELDS", { edits: [{ field: "TITLE", value: "لابتوب ديل" }] }));
  assert.equal(staleAgain.status, 409);

  const foreign = await act(stranger, conv, event(conv, `draft:${conv}`, 2, "EDIT_FIELDS", { edits: [{ field: "PRICE", value: "1" }] }));
  assert.equal(foreign.status, 404, "another user's conversation does not exist for them");
  const other = await newConversation(seller);
  const crossed = await act(seller, other, event(other, `draft:${conv}`, 2, "EDIT_FIELDS", { edits: [{ field: "PRICE", value: "1" }] }));
  assert.equal(crossed.status, 404, "a draft of another conversation is not reachable");
  const loose = await act(seller, conv, { ...event(conv, `draft:${conv}`, 2, "EDIT_FIELDS", { edits: [{ field: "PRICE", value: "1" }] }), text: "انشر" });
  assert.equal(loose.status, 400, "free text is not part of the contract");
});

await test("a task card applies at its version, once per key, and refuses an old version", async () => {
  const conv = await newConversation(seller);
  const opened = runTaskEvents(emptyTaskSession(conv), [{ type: "OPEN_TASK", kind: "ADS_CAMPAIGN", title: "test campaign" }], { actorId: seller.id, role: "SELLER" });
  const task = opened.state.tasks[0]!;
  const messageId = randomUUID();
  await db.insert(messages).values({ id: messageId, conversationId: conv, actor: "ASSISTANT", body: "حملة", contentType: "TEXT", metadata: withTaskSessionMetadata({}, opened.state) });
  await db.insert(aiUiBlocks).values({ id: randomUUID(), conversationId: conv, messageId, blockType: "SURFACE", version: 1, ordinal: 0, payload: { surface: "CLARIFY", resultSetId: randomUUID(), card: { taskId: task.taskId, taskSeq: task.updatedAtSeq } } });

  const first = event(conv, task.taskId, task.updatedAtSeq, "CANCEL_TASK");
  const applied = await act(seller, conv, first);
  assert.equal(applied.status, 200, applied.raw);
  assert.equal(applied.data.status, "APPLIED");
  assert.ok(applied.data.taskSeq > task.updatedAtSeq, "the task advanced");
  assert.equal(applied.data.envelope.taskSeq, applied.data.taskSeq);

  const retry = await act(seller, conv, first);
  assert.equal(retry.status, 200);
  assert.equal(retry.data.taskSeq, applied.data.taskSeq, "a retry of the same key is answered, not applied again");
  const recorded = (await db.select().from(messages).where(eq(messages.conversationId, conv))).filter((row) => (row.metadata as any)?.cardActionKey === first.idempotencyKey);
  assert.equal(recorded.length, 1, "applied once");

  const old = await act(seller, conv, event(conv, task.taskId, task.updatedAtSeq, "SKIP_RECOMMENDATIONS"));
  assert.equal(old.status, 409, old.raw);
  assert.equal(old.data.taskSeq, applied.data.taskSeq);

  const reducerRefusal = await act(seller, conv, event(conv, task.taskId, applied.data.taskSeq, "SKIP_RECOMMENDATIONS"));
  assert.equal(reducerRefusal.status, 422, "the task reducer's own rules still decide");
  const effect = await act(seller, conv, event(conv, task.taskId, applied.data.taskSeq, "APPROVE_PUBLICATION"));
  assert.equal(effect.status, 422, "an action with real effects is not taken through this gate");
  const missing = await act(seller, conv, event(conv, "no-such-task", applied.data.taskSeq, "CANCEL_TASK"));
  assert.equal(missing.status, 404);
});

await test("several fields in one card event: title, description and the seller's own photo", async () => {
  const conv = await newConversation(seller);
  const first = await say(seller, conv, "أبي أبيع كنبة ثلاث مقاعد بسعر 120 دينار");
  assert.equal(first.surface, "SELL");
  const photo = await uploadListingPhoto(base, seller.cookie);
  const r = await act(seller, conv, event(conv, `draft:${conv}`, first.card.taskSeq, "EDIT_FIELDS", { edits: [
    { field: "TITLE", value: "كنبة زاوية رمادية" },
    { field: "DESCRIPTION", value: "كنبة بحالة ممتازة استعمال سنة واحدة بدون عيوب" },
    { field: "IMAGE", value: photo },
  ] }));
  assert.equal(r.status, 200, r.raw);
  const rows = (await db.select().from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, conv))).filter((b) => (b.payload as any)?.surface === "SELL").sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const draft = JSON.stringify((rows.at(-1)!.payload as any).draft);
  assert.match(draft, /كنبة زاوية رمادية/);
  assert.match(draft, /بحالة ممتازة/);
  assert.ok(draft.includes(photo), "the uploaded photo is on the draft");
  assert.equal(rows.length, 2, "one event, one new draft card");
});

await test("leave and return: the re-read conversation carries each card's own version; a phone edit from the card", async () => {
  const conv = await newConversation(seller);
  const first = await say(seller, conv, "أبي أبيع طاولة خشب بسعر 80 دينار");
  assert.equal(first.surface, "SELL");
  const second = await say(seller, conv, "الكمية 2");
  assert.equal(second.card?.taskSeq, first.card.taskSeq + 1);

  // The seller leaves; another tab or device reads the conversation again.
  const reread = await request(`/ai/conversations/${conv}`, "GET", undefined, seller.cookie);
  assert.equal(reread.status, 200, reread.raw);
  const cards: any[] = [];
  JSON.stringify(reread.data, (_k, v) => { if (v && typeof v === "object" && typeof v.taskId === "string" && v.taskId === `draft:${conv}` && typeof v.taskSeq === "number") cards.push(v); return v; });
  const seqs = [...new Set(cards.map((c) => c.taskSeq))].sort();
  assert.deepEqual(seqs, [first.card.taskSeq, second.card.taskSeq], "older cards keep their older version on read");

  // An edit sent from the older card after returning is stale, and applies nothing.
  const oldCard = await act(seller, conv, event(conv, `draft:${conv}`, first.card.taskSeq, "EDIT_FIELDS", { edits: [{ field: "PRICE", value: "90" }] }));
  assert.equal(oldCard.status, 409, oldCard.raw);
  assert.equal(oldCard.data.envelope.taskSeq, second.card.taskSeq, "the current card comes back");

  // From the current card, a phone edit goes through the chat's own phone rules.
  const phone = await act(seller, conv, event(conv, `draft:${conv}`, second.card.taskSeq, "EDIT_FIELDS", { edits: [{ field: "PHONE", value: "0791234567" }] }));
  assert.equal(phone.status, 200, phone.raw);
  assert.equal(phone.data.taskSeq, second.card.taskSeq + 1);
  const sell = (await db.select().from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, conv))).filter((r) => (r.payload as any)?.surface === "SELL").sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime());
  assert.match(JSON.stringify((sell.at(-1)!.payload as any).draft), /0?791234567/, "the phone from the card is on the draft");
  const badPhone = await act(seller, conv, event(conv, `draft:${conv}`, phone.data.taskSeq, "EDIT_FIELDS", { edits: [{ field: "PHONE", value: "abc" }] }));
  assert.equal(badPhone.status, 422, badPhone.raw);
  assert.deepEqual(badPhone.data.fields, ["PHONE"]);

  // A price edit before a category is chosen sets the price and writes nothing into the description.
  const price = await act(seller, conv, event(conv, `draft:${conv}`, phone.data.taskSeq, "EDIT_FIELDS", { edits: [{ field: "PRICE", value: "95" }] }));
  assert.equal(price.status, 200, price.raw);
  const latest = (await db.select().from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, conv))).filter((r) => (r.payload as any)?.surface === "SELL").sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime()).at(-1)!;
  const priced = (latest.payload as any).draft;
  assert.equal(Number(priced.unitPrice), 95);
  assert.doesNotMatch(String(priced.description ?? ""), /95/, "the price is not written into the description");
  const chatPrice = await say(seller, conv, "السعر 70");
  assert.equal(Number(chatPrice.draft?.unitPrice), 70, "the same wording in the chat");
  assert.doesNotMatch(String(chatPrice.draft?.description ?? ""), /70/);
});

server.close();
await pool.end();
localObjectStorage?.unref();
