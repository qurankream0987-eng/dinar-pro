/**
 * C2 step 2 — the one gate for card events, over real HTTP and a disposable database.
 *
 * - A seller draft card carries taskId "draft:<conversation>" and its version; a newer draft
 *   from the chat makes the old card stale (409 with the current card, nothing applied).
 * - A task card (task session) applies a state-only action at the current version, advances it,
 *   answers a retry of the same key with the same result, and refuses the old version.
 * - Another user, a foreign task and a malformed body are refused; nothing is applied.
 */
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

  const current = await act(seller, conv, event(conv, `draft:${conv}`, 2, "EDIT_FIELDS", { edits: [{ field: "PRICE", value: "150" }] }));
  assert.equal(current.status, 422, current.raw);
  assert.equal(current.data.reason, "ACTION_NOT_ALLOWED", "in-card editing arrives in step 3");
  assert.equal((await db.select().from(aiUiBlocks).where(eq(aiUiBlocks.conversationId, conv))).length, blocksBefore, "nothing applied");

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

server.close();
await pool.end();
