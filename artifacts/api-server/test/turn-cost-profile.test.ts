/**
 * Phase 4 — what one chat turn costs the server: database statements, repeated statements, time,
 * and the characters sent to the model (TURN_COST). The model is a stub, so the time here is
 * Jassim's own work, not a provider's.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool } from "@workspace/db";
import app from "../src/app";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import { seedSearchFixture } from "./search-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { withTurnReadMemo } from "../src/lib/turn-read-memo";
import { isGreetingOrThanks } from "../src/ai/model-routing";
import { aiResultSets, db } from "@workspace/db";
import { and, desc, eq } from "drizzle-orm";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
let modelInputs: { chars: number; system: number }[] = [];
app.locals.conversationModelGateway = {
  async proposeToolCall(input, ...rest) {
    const size = (value: unknown) => (JSON.stringify(value) ?? "").length;
    modelInputs.push({ chars: size(input) + size(rest[0]), system: size(input.filter((item) => item.role === "system")) });
    return { id: "stub", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.8, conversationalReply: "تمام" }) };
  },
} satisfies ConversationModelGateway;

const statements: string[] = [];
let recording = false;
const textOf = (query: unknown) => (typeof query === "string" ? query : String((query as { text?: unknown })?.text ?? ""));
const watched = new WeakSet<object>();
pool.on("connect", (client) => watch(client as never));
function watch(client: { query: (...args: never[]) => unknown }) {
  if (watched.has(client)) return;
  watched.add(client);
  const original = client.query.bind(client);
  client.query = ((...args: never[]) => {
    if (recording) statements.push(textOf(args[0]));
    return original(...args);
  }) as never;
}

await seedSearchFixture();
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
async function post(path: string, body: unknown, cookie = "") {
  const response = await fetch(`${origin}/api${path}`, { method: "POST", headers: { "content-type": "application/json", origin, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  return { status: response.status, text: await response.text(), cookie: response.headers.getSetCookie().find((value) => value.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
const password = "turn-cost-password-1";
const account = await post("/auth/register", { displayName: "قياس", phoneCountryCode: "+962", phoneNumber: `79${(Date.now() % 10_000_000).toString().padStart(7, "0")}`, accountCountry: "JO", password, confirmPassword: password, acceptTerms: true });
assert.equal(account.status, 201, account.text);

const TURNS = [
  { key: "greeting", say: "مرحبا" }, { key: "search", say: "ابحث عن لابتوب" }, { key: "refine", say: "الأرخص" }, { key: "open", say: "افتح الأول" },
  { key: "question", say: "اشرح لي كيف تعمل البطارية في الهاتف" }, { key: "search2", say: "ابحث عن سيارة كيا" }, { key: "question2", say: "ليش السماء زرقاء؟" },
];
type Row = { key: string; statements: number; repeated: number; ms: number; modelChars: number };
async function measure(label: string): Promise<{ rows: Row[]; replies: string[] }> {
  const conversation = JSON.parse((await post("/ai/conversations", {}, account.cookie)).text).id as string;
  for (const warm of ["مرحبا", "ابحث عن هاتف"]) await post(`/ai/conversations/${conversation}/turns`, { message: warm, clientMessageId: randomUUID() }, account.cookie);
  const rows: Row[] = [];
  const replies: string[] = [];
  for (const turn of TURNS) {
    statements.length = 0;
    modelInputs = [];
    recording = true;
    const started = performance.now();
    const reply = await post(`/ai/conversations/${conversation}/turns`, { message: turn.say, clientMessageId: randomUUID() }, account.cookie);
    const ms = Math.round(performance.now() - started);
    recording = false;
    assert.match(reply.text, /"type":"complete"/u, turn.say);
    const complete = reply.text.split("\n").find((line) => line.includes('"type":"complete"'))!;
    const body = JSON.parse(complete.replace(/^data:\s*/u, "")) as { message?: { body?: string } };
    replies.push(`${body.message?.body}|${[...new Set([...reply.text.matchAll(/"title":"([^"]+)"/gu)].map((match) => match[1]))].join(",")}`);
    const distinct = new Set(statements);
    rows.push({ key: turn.key, statements: statements.length, repeated: statements.length - distinct.size, ms, modelChars: modelInputs.reduce((sum, item) => sum + item.chars, 0) });
  }
  for (const row of rows) console.log("TURN_COST", label, JSON.stringify(row));
  return { rows, replies };
}
const total = (rows: Row[], field: "statements" | "ms" | "modelChars") => rows.reduce((sum, row) => sum + row[field], 0);

await test("TC-1 the two switches make a turn cheaper and change no answer", async () => {
  delete process.env.DINAR_TURN_READ_MEMO;
  delete process.env.DINAR_LEAN_GREETING;
  const off = await measure("off");
  process.env.DINAR_TURN_READ_MEMO = "on";
  process.env.DINAR_LEAN_GREETING = "on";
  const on = await measure("on");
  console.log("TURN_COST_TOTAL", JSON.stringify({ off: { statements: total(off.rows, "statements"), ms: total(off.rows, "ms"), greetingChars: off.rows[0]!.modelChars }, on: { statements: total(on.rows, "statements"), ms: total(on.rows, "ms"), greetingChars: on.rows[0]!.modelChars } }));
  assert.deepEqual(on.replies, off.replies);
  assert.ok(total(on.rows, "statements") < total(off.rows, "statements") * 0.9, "fewer statements");
  assert.ok(on.rows[0]!.modelChars < off.rows[0]!.modelChars * 0.75, "a greeting sends less");
  assert.equal(off.rows.find((row) => row.key === "search")!.modelChars, 0, "a search needs no model");
});

await test("TC-2 only greetings and thanks go without tools", () => {
  for (const say of ["مرحبا", "السلام عليكم", "شكرا جزيلا", "هلا يا جاسم", "thanks"]) assert.equal(isGreetingOrThanks(say), true, say);
  for (const say of ["نعم", "تمام", "طيب", "اكيد", "مرحبا بدي لابتوب", "شكرا، احذف الإعلان", ""]) assert.equal(isGreetingOrThanks(say), false, say);
});

await test("TC-3 a turn always sees what it wrote", async () => {
  const [conversation] = (await db.select().from(aiResultSets).limit(1)).map((row) => row.conversationId);
  const market = (await db.select().from(aiResultSets).where(eq(aiResultSets.conversationId, conversation!)).limit(1))[0]!.marketId;
  const latest = (limit = 1) => db.select().from(aiResultSets).where(and(eq(aiResultSets.conversationId, conversation!), eq(aiResultSets.marketId, market))).orderBy(desc(aiResultSets.createdAt)).limit(limit);
  const add = (executor: Pick<typeof db, "insert">, id: string, offset: number) =>
    executor.insert(aiResultSets).values({ id, conversationId: conversation!, marketId: market, query: { kind: "MEMO_TEST" }, resourceIds: [], createdAt: new Date(Date.now() + offset), expiresAt: new Date(Date.now() + 60_000) });
  await withTurnReadMemo(async () => {
    const count = async (work: () => Promise<unknown>) => { statements.length = 0; recording = true; await work(); recording = false; return statements.length; };
    await latest(5);
    assert.equal(await count(() => latest(3)), 0, "a repeated read is not sent again");
    assert.ok((await latest(3)).length <= 3);
    const shared = await latest(2);
    (shared[0]!.query as Record<string, unknown>).changed = true;
    assert.equal((await latest(2))[0]!.query && ((await latest(2))[0]!.query as Record<string, unknown>).changed, undefined, "a caller's change stays its own");

    const first = randomUUID();
    await add(db, first, 1_000);
    assert.equal((await latest())[0]!.id, first, "after a plain write");

    const second = randomUUID();
    await db.transaction(async (tx) => {
      await add(tx as never, second, 2_000);
      assert.equal((await latest())[0]!.id, first, "not committed yet");
    });
    assert.equal((await latest())[0]!.id, second, "after a transaction");

    await assert.rejects(db.transaction(async (tx) => { await add(tx as never, randomUUID(), 3_000); throw new Error("undo"); }));
    assert.equal((await latest())[0]!.id, second, "after a rolled back transaction");
  });
  statements.length = 0;
  recording = true;
  await latest(); await latest();
  recording = false;
  assert.equal(statements.length, 2, "outside a turn nothing is remembered");
});

server.close();
await pool.end();
