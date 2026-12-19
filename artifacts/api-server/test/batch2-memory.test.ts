/**
 * Batch 2 (A5, A7) — conversation memory: time windows in the user's time zone, and the four
 * guarantees the owner asked for: a database failure neither breaks the turn nor invents memory,
 * no memory text reaches the logs, a forgotten item does not come back, and one user never sees
 * another's memory. Disposable loopback database only; no model calls.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { conversations, db, markets, messages, pool, users } from "@workspace/db";
import { DEFAULT_MARKET } from "@workspace/global";
import { conversationMemoryContext, parseMemoryTimeRange, renderMemoryContext, searchConversationMemory } from "../src/ai/conversation-memory";
import { PersonalContextService } from "../src/ai/personal-context-service";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
after(() => pool.end());

const runId = randomUUID().slice(0, 8);
const [market] = await db.select().from(markets).where(eq(markets.id, DEFAULT_MARKET)).limit(1);
assert.ok(market);

async function user(name: string) {
  const id = randomUUID();
  await db.insert(users).values({
    id, displayName: name, phoneCountryCode: "+962", phoneNumber: `79${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`,
    normalizedPhone: `b2m-${runId}-${id}`, accountCountry: "JO", activeMarketId: market!.id, passwordHash: "fixture-unused", timeZone: "Asia/Amman",
  });
  return id;
}
async function conversation(ownerUserId: string) {
  const id = randomUUID();
  await db.insert(conversations).values({ id, kind: "AI", ownerUserId, marketId: market!.id });
  return id;
}
async function message(conversationId: string, senderId: string, body: string, createdAt: Date) {
  const id = randomUUID();
  await db.insert(messages).values({ id, conversationId, actor: "USER", senderId, body, metadata: {}, createdAt });
  return id;
}

const alice = await user(`B2M alice ${runId}`);
const bob = await user(`B2M bob ${runId}`);
const aliceConv = await conversation(alice);
const bobConv = await conversation(bob);
const SECRET = `مكيف-سري-${runId}`;
const now = new Date();
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const recent = await message(aliceConv, alice, `أبحث عن ${SECRET} انفرتر`, daysAgo(0.01));
const old = await message(aliceConv, alice, `سألت عن ${SECRET} قديمًا`, daysAgo(20));
await message(bobConv, bob, `بوب يسأل عن ${SECRET}`, daysAgo(0.01));

test("A5: Arabic time phrases become whole local days in the user's time zone", () => {
  // 2026-12-19 00:30 in Amman (UTC+3) is still 2026-12-18 in UTC.
  const at = new Date("2026-12-18T21:30:00Z");
  const yesterday = parseMemoryTimeRange("ماذا قلت أمس عن المكيف؟", "Asia/Amman", at)!;
  assert.equal(yesterday.from.toISOString(), "2026-12-17T21:00:00.000Z", "Amman's 18 December starts at 21:00 UTC on the 17th");
  assert.equal(yesterday.to.toISOString(), "2026-12-18T21:00:00.000Z");
  const utcYesterday = parseMemoryTimeRange("امبارح", "UTC", at)!;
  assert.equal(utcYesterday.from.toISOString(), "2026-12-17T00:00:00.000Z", "the same instant is a different day in UTC");
  const lastWeek = parseMemoryTimeRange("الأسبوع الماضي", "Asia/Amman", at)!;
  assert.equal(lastWeek.to.toISOString(), "2026-12-18T21:00:00.000Z");
  assert.equal(lastWeek.to.getTime() - lastWeek.from.getTime(), 7 * 86_400_000);
  assert.equal(parseMemoryTimeRange("قبل أمس", "Asia/Amman", at)!.label, "قبل أمس");
  assert.equal(parseMemoryTimeRange("آخر ٣ أيام", "Asia/Amman", at)!.label, "آخر 3 أيام");
  const lastMonth = parseMemoryTimeRange("الشهر الماضي", "Asia/Amman", at)!;
  assert.equal(lastMonth.from.toISOString(), "2026-10-31T21:00:00.000Z", "1 November in Amman (UTC+3)");
  assert.equal(lastMonth.to.toISOString(), "2026-11-30T21:00:00.000Z", "to 1 December in Amman");
  assert.equal(parseMemoryTimeRange("أبحث عن مكيف", "Asia/Amman", at), null, "no time words → no window");
  assert.ok(parseMemoryTimeRange("أمس", "Not/AZone", at), "an unknown zone reads as UTC instead of failing");
});

test("A5: search honours from/to and keeps ownership", async () => {
  const window = parseMemoryTimeRange("آخر 3 أيام", "Asia/Amman", now)!;
  const inWindow = await searchConversationMemory({ actorId: alice, query: SECRET, from: window.from, to: window.to });
  assert.deepEqual(inWindow.map((hit) => hit.messageId), [recent], "only the message inside the window");
  const all = await searchConversationMemory({ actorId: alice, query: SECRET });
  assert.deepEqual(new Set(all.map((hit) => hit.messageId)), new Set([recent, old]));
  const lastWeek = parseMemoryTimeRange("الأسبوع الماضي", "Asia/Amman", now)!;
  // The 20-day-old message is outside «الأسبوع الماضي» whatever the clock reads now.
  assert.ok(!(await searchConversationMemory({ actorId: alice, query: SECRET, from: lastWeek.from, to: lastWeek.to })).some((hit) => hit.messageId === old));
  assert.equal((await searchConversationMemory({ actorId: alice, query: SECRET, from: window.to, to: window.from })).length, 0, "an inverted window is empty, not widened");
  assert.equal((await searchConversationMemory({ actorId: alice, query: SECRET, from: new Date("invalid") })).length, 2, "an invalid date is ignored, not an error");
});

test("A7: one user never sees another's memory", async () => {
  const bobHits = await searchConversationMemory({ actorId: bob, query: SECRET });
  assert.ok(bobHits.length === 1 && bobHits[0]!.conversationId === bobConv);
  assert.equal((await searchConversationMemory({ actorId: bob, query: SECRET, conversationId: aliceConv })).length, 0);
  const context = await conversationMemoryContext({ actorId: bob, conversationId: aliceConv, marketId: market!.id, query: SECRET });
  assert.ok(!renderMemoryContext(context).includes("أبحث عن"), "Alice's words never enter Bob's context");
});

test("A7: a database failure gives no memory, never an error or an invented memory", async () => {
  const original = { transaction: db.transaction, select: db.select };
  (db as any).transaction = () => Promise.reject(new Error("database down"));
  (db as any).select = () => { throw new Error("database down"); };
  try {
    assert.deepEqual(await searchConversationMemory({ actorId: alice, query: SECRET }), []);
    const context = await conversationMemoryContext({ actorId: alice, conversationId: aliceConv, marketId: market!.id, query: SECRET });
    assert.equal(context, null, "the turn continues without memory");
    assert.equal(renderMemoryContext(context), "", "nothing is rendered into the model context");
  } finally {
    (db as any).transaction = original.transaction;
    (db as any).select = original.select;
  }
  assert.equal((await searchConversationMemory({ actorId: alice, query: SECRET })).length, 2, "works again once the database is back");
});

test("A7: memory text never reaches the logs", async () => {
  const written: string[] = [];
  const capture = (stream: NodeJS.WriteStream) => {
    const original = stream.write.bind(stream);
    stream.write = ((chunk: unknown, ...rest: unknown[]) => { written.push(String(chunk)); return (original as any)(chunk, ...rest); }) as typeof stream.write;
    return () => { stream.write = original as typeof stream.write; };
  };
  const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
  const saved = consoleMethods.map((name) => console[name]);
  consoleMethods.forEach((name) => { console[name] = (...args: unknown[]) => { written.push(args.map(String).join(" ")); }; });
  const restoreOut = capture(process.stdout);
  const restoreErr = capture(process.stderr);
  const original = db.transaction;
  try {
    await searchConversationMemory({ actorId: alice, query: SECRET });
    await conversationMemoryContext({ actorId: alice, conversationId: aliceConv, marketId: market!.id, query: SECRET });
    (db as any).transaction = () => Promise.reject(new Error("database down"));
    await searchConversationMemory({ actorId: alice, query: SECRET });
  } finally {
    (db as any).transaction = original;
    restoreOut();
    restoreErr();
    consoleMethods.forEach((name, index) => { console[name] = saved[index]!; });
  }
  assert.ok(!written.some((line) => line.includes(SECRET)), "no stored memory text is logged, on success or failure");
});

test("A7: a forgotten item does not come back", async () => {
  const service = new PersonalContextService();
  const owner = await user(`B2M forget ${runId}`);
  const conv = await conversation(owner);
  await service.processInteraction({ userId: owner, eventId: `e1-${runId}`, text: "أحب الساعات الذكية", source: "CONVERSATION", conversationId: conv });
  const before = (await service.listUserMemories(owner)).filter((memory) => memory.status === "ACTIVE");
  assert.ok(before.length > 0, "the preference was remembered");
  const topic = before[0]!.topic;
  await service.forgetMemory(owner, topic, `forget-${runId}`);
  assert.ok(!(await service.listUserMemories(owner)).some((memory) => memory.topic === topic && memory.status === "ACTIVE"));
  // A late retry of the same event, and a new passing mention, do not rebuild it.
  await service.processInteraction({ userId: owner, eventId: `e1-${runId}`, text: "أحب الساعات الذكية", source: "CONVERSATION", conversationId: conv });
  await service.processInteraction({ userId: owner, eventId: `e2-${runId}`, text: "شفت إعلان عن الساعات الذكية", source: "SEARCH", conversationId: conv });
  assert.ok(!(await service.listUserMemories(owner)).some((memory) => memory.topic === topic && memory.status === "ACTIVE"), "forgotten stays forgotten");
  assert.ok(!(await service.getRelevantContext(owner, "الساعات الذكية", conv)).some((memory) => memory.topic === topic));
});
