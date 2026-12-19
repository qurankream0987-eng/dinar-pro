/** No card beyond the existing ADVICE source label (a block with no sections, values or actions). */
const onlyAdviceLabel = (blocks: any[]) =>
  blocks.every((b) => b.type === "SURFACE" && b.payload.surface === "ADVICE" && !b.payload.displaySurface && !(b.payload.listings ?? []).length && !(b.payload.card?.allowedActions ?? []).length);

/**
 * Universal cards foundation (owner directive, Dec 19), through the real API, runtime, card
 * contract and database with a scripted model gateway (no provider, no paid call):
 *   WP1 data state apart from the lifecycle: LIVE only with evidence, never from refresh.strategy;
 *   WP3 an action keeps the card it came from (attribution only), through settlement and replay;
 *   WP5 «الثاني» binds to the card the user has in view; an unverifiable reference resolves to
 *       nothing rather than to another set; without a reference the old rule holds;
 *   WP6 non-commercial journeys, with known gaps recorded as such, not tuned to pass;
 *   Decision 5: the Connect workflow card is not offered.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { aiResultSets, db, markets, offers, orders, pool } from "@workspace/db";
import { ComposedSurfaceSchema, parseCardEnvelope } from "@workspace/api-zod/surface-composition";
import app from "../src/app";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import { buildCardEnvelope, cardReferenceToken, parseCardReferenceToken } from "../src/ai/card-envelope";
import { confirmPendingAction, pendingSourceSurface, resolveReference } from "../src/ai/action-foundation";
import { runInTurn } from "../src/ai/turn-context";
import { CONNECT_WORKFLOW_TOOL, executeModelTool, modelToolDefinitions } from "../src/ai/tool-registry";
import { resolveMarket } from "../src/lib/markets";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT"; // «أبي الثاني» opens a purchase review (the ledger path)
delete process.env.BDINAR_CONNECT_WORKFLOW_CARD;
const run = randomUUID().slice(0, 6);

type Script = (last: string) => Record<string, unknown> | undefined;
let script: Script = () => undefined;
let modelCalls = 0;
app.locals.conversationModelGateway = {
  providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fx/universal-cards" },
  async proposeToolCall(messages) {
    modelCalls++;
    const last = String(messages.filter((m) => m.role === "user").at(-1)?.content ?? "");
    const extra = script(last) ?? {};
    return { id: "c", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "تفضل.", ...extra }), usage: { inputTokens: 100, outputTokens: 20 } } as any;
  },
} as ConversationModelGateway;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = 1;
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const r = await fetch(base + p, { method, headers: { "content-type": "application/json", "X-Forwarded-For": `203.0.119.${ipn++ % 250}`, ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const raw = await r.text(); let data: any; try { data = JSON.parse(raw); } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 51_690_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Uc-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", { displayName: `UniversalCards ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie };
}
type Turn = { body: string; blocks: any[]; payload: any; modelCalls: number };
async function say(actor: Actor, conversationId: string, message: string, surfaceRef?: string): Promise<Turn> {
  const before = modelCalls;
  const r = await fetch(`${base}/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: actor.cookie }, body: JSON.stringify({ message, ...(surfaceRef ? { surfaceRef } : {}) }) });
  const raw = await r.text();
  const done = raw.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((e) => e.type === "complete");
  assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
  const blocks = done.assistantMessage.blocks ?? [];
  return { body: String(done.assistantMessage.body), blocks, payload: blocks[0]?.payload ?? {}, modelCalls: modelCalls - before };
}
const conversation = async (actor: Actor) => (await request("/ai/conversations", "POST", {}, actor.cookie)).data.id as string;
async function publish(seller: Actor, title: string, price: string) {
  const created = await request("/listings", "POST", {
    title, description: `${title} للاختبار`, category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
    attributes: {}, unitPrice: price, inventoryMode: "LIMITED", availableQuantity: 4, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
  }, seller.cookie);
  assert.equal(created.status, 201, created.raw);
  return created.data.id as string;
}
const actionRows = async (conversationId: string) =>
  (await db.select().from(aiResultSets).where(eq(aiResultSets.conversationId, conversationId)))
    .filter((row) => (row.query as { kind?: unknown }).kind === "ACTION");

const seller = await account("seller");
const buyer = await account("buyer");
const stranger = await account("stranger");
const listingIds = [] as string[];
for (const [title, price] of [[`مزهرية زرقاء ${run}`, "11"], [`مزهرية خضراء ${run}`, "12"], [`مزهرية حمراء ${run}`, "13"]] as const)
  listingIds.push(await publish(seller, title, price));
const [joRow] = await db.select().from(markets).where(eq(markets.id, "JO"));
const JO = await resolveMarket(joRow!);
const noButtons = (surface: any) => surface.sections.every((section: any) => section.type !== "actions" && section.type !== "options");

// ─── WP1 ─────────────────────────────────────────────────────────────────────

const baseSource = {
  conversationId: randomUUID(),
  marketId: "JO",
  currency: "JOD",
  resultSetId: randomUUID(),
  payload: { resourceIds: ["a", "b"] },
  sourceTimestamp: new Date("2026-12-19T10:00:00.000Z"),
};

await test("WP1 data state: no evidence is UNKNOWN; REFETCH/RESTORE alone never make LIVE; sourceTimestamp is not reused", () => {
  const plain = buildCardEnvelope({ ...baseSource, presentation: "CARDS" })!;
  assert.equal(plain.refresh.strategy, "REFETCH");
  assert.deepEqual(plain.data, { freshness: "UNKNOWN" });
  const restore = buildCardEnvelope({ ...baseSource, token: "CLARIFY", payload: {} })!;
  assert.equal(restore.refresh.strategy, "RESTORE");
  assert.deepEqual(restore.data, { freshness: "UNKNOWN" });
  const live = buildCardEnvelope({ ...baseSource, presentation: "CARDS", data: { freshness: "LIVE" } })!;
  assert.deepEqual(live.data, { freshness: "LIVE" }, "no retrievedAt is invented from sourceTimestamp");
  const retrievedAt = new Date("2026-12-19T10:00:05.000Z");
  assert.equal(buildCardEnvelope({ ...baseSource, presentation: "CARDS", data: { freshness: "LIVE", retrievedAt } })!.data?.retrievedAt, retrievedAt.toISOString());
  // The lifecycle is untouched by the data state.
  assert.equal(live.status.lifecycle, plain.status.lifecycle);
});

await test("WP1 data state: a snapshot stays a snapshot until its stored record is known to be expired", () => {
  const checkedAt = new Date("2026-12-19T12:00:00.000Z");
  const snapshot = buildCardEnvelope({ ...baseSource, token: "CLARIFY", payload: {}, expiresAt: new Date("2026-12-19T13:00:00.000Z"), data: { freshness: "SNAPSHOT", retrievedAt: baseSource.sourceTimestamp, checkedAt } })!;
  assert.equal(snapshot.data?.freshness, "SNAPSHOT");
  assert.equal(snapshot.data?.retrievedAt, baseSource.sourceTimestamp.toISOString());
  const stale = buildCardEnvelope({ ...baseSource, token: "CLARIFY", payload: {}, expiresAt: new Date("2026-12-19T11:00:00.000Z"), data: { freshness: "SNAPSHOT", checkedAt } })!;
  assert.equal(stale.data?.freshness, "STALE");
  // An envelope stored before this change (no data, no reference) still parses.
  const { data: _data, referenceToken: _ref, ...legacy } = buildCardEnvelope({ ...baseSource, presentation: "CARDS" })!;
  assert.ok(parseCardEnvelope(legacy));
});

await test("WP5 reference token: only result rails carry one; it round-trips; malformed tokens are no reference", () => {
  const rail = buildCardEnvelope({ ...baseSource, presentation: "CARDS" })!;
  assert.equal(rail.referenceToken, `rs1.${baseSource.resultSetId}.PRODUCT_RESULT_CARD`);
  assert.deepEqual(parseCardReferenceToken(rail.referenceToken), { resultSetId: baseSource.resultSetId, surfaceId: rail.surfaceId });
  assert.equal(buildCardEnvelope({ ...baseSource, token: "CLARIFY", payload: {} })!.referenceToken, undefined);
  for (const bad of [undefined, 7, "", `${baseSource.resultSetId}:PRODUCT_RESULT_CARD`, "rs1.x/y.PRODUCT_RESULT_CARD", "rs2.abc.PRODUCT_RESULT_CARD", "rs1.abc.lower"])
    assert.equal(parseCardReferenceToken(bad), undefined, String(bad));
  assert.equal(cardReferenceToken("bad id", "PRODUCT_RESULT_CARD"), undefined);
});

// ─── WP5 + WP3 through the turn route ───────────────────────────────────────

const searchTurn = async (conversationId: string) => {
  const turn = await say(buyer, conversationId, `ابي مزهرية ${run}`);
  const block = turn.blocks.find((b) => b.type === "LISTING_RESULTS" && b.payload.resourceIds?.length >= 3);
  assert.ok(block, JSON.stringify(turn.blocks).slice(0, 400));
  return block.payload as { resultSetId: string; resourceIds: string[]; card: any };
};
/** A newer result set the user has not seen (a background refresh), rotated so «الثاني» differs. */
const backgroundSet = async (conversationId: string, shown: string[]) => {
  const id = randomUUID();
  await db.insert(aiResultSets).values({ id, conversationId, marketId: "JO", query: {}, resourceIds: [shown[1]!, shown[2]!, shown[0]!], expiresAt: new Date(Date.now() + 3_600_000) });
  return id;
};

let attributed: { conversationId: string; actionId: string; surfaceId: string } | undefined;

await test("WP5 «الثاني» binds to the card in view, not to a newer background set; the action keeps its card (WP3)", async () => {
  const conversationId = await conversation(buyer);
  const shown = await searchTurn(conversationId);
  assert.equal(shown.card?.data?.freshness, "LIVE", "a fresh search is LIVE");
  assert.ok(shown.card?.referenceToken);
  await backgroundSet(conversationId, shown.resourceIds);
  await say(buyer, conversationId, "أبي الثاني", shown.card.referenceToken);
  const rows = await actionRows(conversationId);
  assert.equal(rows.length, 1, JSON.stringify(rows.map((r) => r.query)).slice(0, 300));
  const query = rows[0]!.query as { targetResource: string; sourceSurfaceId?: string; ownerId: string };
  assert.equal(query.targetResource, shown.resourceIds[1], "the second item of the card the user saw");
  assert.equal(query.sourceSurfaceId, shown.card.surfaceId);
  assert.equal(query.ownerId, buyer.id);
  attributed = { conversationId, actionId: rows[0]!.id, surfaceId: shown.card.surfaceId };
});

await test("WP5 without a reference the existing rule holds (latest live set), and no attribution is invented", async () => {
  const conversationId = await conversation(buyer);
  const shown = await searchTurn(conversationId);
  const newer = await backgroundSet(conversationId, shown.resourceIds);
  await say(buyer, conversationId, "أبي الثاني");
  const rows = await actionRows(conversationId);
  assert.equal(rows.length, 1);
  const query = rows[0]!.query as { targetResource: string; sourceSurfaceId?: string };
  const [newerRow] = await db.select().from(aiResultSets).where(eq(aiResultSets.id, newer));
  assert.equal(query.targetResource, newerRow!.resourceIds[1], "unchanged fallback: the latest live listing set");
  assert.equal(query.sourceSurfaceId, undefined);
});

await test("WP5 a reference that does not check out resolves to nothing, never to another set", async () => {
  const conversationId = await conversation(buyer);
  const shown = await searchTurn(conversationId);
  await backgroundSet(conversationId, shown.resourceIds);
  const surface = () => parseCardReferenceToken(shown.card.referenceToken)!;
  const resolve = (actorId: string, conv = conversationId, ref = surface()) =>
    runInTurn(randomUUID(), () => resolveReference({ conversationId: conv, marketId: "JO", actorId, message: "أبي الثاني" }), { surface: ref });
  assert.equal((await resolve(buyer.id))?.resourceId, shown.resourceIds[1]);
  // Another person's reference, or this card named in another conversation: nothing.
  assert.equal(await resolve(stranger.id), undefined);
  const strangerConv = await conversation(stranger);
  assert.equal(await resolve(stranger.id, strangerConv), undefined);
  // Out of range on the referenced card: nothing (not the background set's item).
  assert.equal(await runInTurn(randomUUID(), () => resolveReference({ conversationId, marketId: "JO", actorId: buyer.id, message: "أبي العاشر" }), { surface: surface() }), undefined);
  // A set id that is not a listing set (an action row) or does not exist: nothing.
  assert.equal(await resolve(buyer.id, conversationId, { resultSetId: randomUUID(), surfaceId: "x:PRODUCT_RESULT_CARD" }), undefined);
  // Expired since the user saw it: nothing, and the turn opens no review.
  await db.update(aiResultSets).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(aiResultSets.id, shown.resultSetId));
  assert.equal(await resolve(buyer.id), undefined);
  await say(buyer, conversationId, "أبي الثاني", shown.card.referenceToken);
  assert.equal((await actionRows(conversationId)).length, 0);
  // A malformed reference is ignored at the route: the old rule applies.
  const turn = await say(buyer, conversationId, "مرحبا", "not-a-token");
  assert.ok(turn.body.length > 0);
});

await test("WP3 attribution survives settlement and an idempotent replay, and changes no outcome", async () => {
  assert.ok(attributed, "depends on the WP5 attribution test");
  const first = await confirmPendingAction({ actionId: attributed!.actionId, actorId: buyer.id, market: JO, decision: "CANCEL" });
  const replay = await confirmPendingAction({ actionId: attributed!.actionId, actorId: buyer.id, market: JO, decision: "CANCEL" });
  assert.equal(first.status, "CANCELLED");
  assert.equal(replay.status, first.status, "a replay returns the recorded outcome");
  const [row] = await db.select().from(aiResultSets).where(and(eq(aiResultSets.id, attributed!.actionId), eq(aiResultSets.conversationId, attributed!.conversationId)));
  const query = row!.query as { status: string; sourceSurfaceId?: string };
  assert.equal(query.status, "CANCELLED");
  assert.equal(query.sourceSurfaceId, attributed!.surfaceId);
  // Attribution needs a checked reference whose card shows the target.
  const verified = { resultSetId: "s", surfaceId: "s:PRODUCT_RESULT_CARD", verified: { resourceIds: ["a", "b"] } };
  assert.equal(pendingSourceSurface(verified, "b"), "s:PRODUCT_RESULT_CARD");
  assert.equal(pendingSourceSurface(verified, "z"), undefined);
  assert.equal(pendingSourceSurface({ resultSetId: "s", surfaceId: "s:PRODUCT_RESULT_CARD" }, "b"), undefined, "unchecked");
  assert.equal(pendingSourceSurface(undefined, "b"), undefined);
});

// ─── Decision 5 ─────────────────────────────────────────────────────────────

await test("Decision 5: the Connect workflow tool is not offered to the model, and a direct call is refused", async () => {
  const conversationId = await conversation(buyer);
  const context = { actorId: buyer.id, conversationId, market: JO, currentMessageId: randomUUID() } as any;
  assert.equal(modelToolDefinitions(context).some((tool) => tool.name === CONNECT_WORKFLOW_TOOL), false);
  assert.equal(modelToolDefinitions(context, ["BUYER", "SELLER"]).some((tool) => tool.name === CONNECT_WORKFLOW_TOOL), false);
  await assert.rejects(executeModelTool(CONNECT_WORKFLOW_TOOL, JSON.stringify({ steps: [] }), context), (error: any) => error.code === "TOOL_NOT_ALLOWED");
});

// ─── WP6 non-commercial characterization (fake gateway) ─────────────────────

const characterization: Record<string, "PASS" | "KNOWN_GAP"> = {};

await test("WP6-a a general question gets no card", async () => {
  script = () => ({ conversationalReply: "عاصمة اليابان طوكيو." });
  try {
    const turn = await say(buyer, await conversation(buyer), "ما هي عاصمة اليابان؟");
    assert.equal(turn.modelCalls > 0, true, "answered by the (fake) model");
    assert.equal(turn.payload.displaySurface, undefined);
    // Observed, unchanged: a general answer carries only the ADVICE source label («معلومة عامة…»).
    assert.ok(onlyAdviceLabel(turn.blocks), JSON.stringify(turn.blocks).slice(0, 300));
    characterization["WP6-a"] = "PASS";
  } finally { script = () => undefined; }
});

const englishPlan = { planCard: { title: "خطة تعلم الإنجليزية", goal: "محادثة يومية خلال ثلاثة أشهر", steps: [{ title: "حدد مستواك" }, { title: "ساعتان يوميًا" }, { title: "تدرب على المحادثة" }] } };

await test("WP6-b a simple plan is one actionless plan card with PLAN_NOTICE", async () => {
  script = () => englishPlan;
  try {
    const turn = await say(buyer, await conversation(buyer), "أبي خطة أتعلم فيها الإنجليزية");
    const surface = ComposedSurfaceSchema.parse(turn.payload.displaySurface);
    assert.equal(surface.testId, "plan-card");
    assert.ok(noButtons(surface));
    assert.match(JSON.stringify(surface), /لم يُنفَّذ أي خطوة/u);
    assert.equal((turn.payload.card?.allowedActions ?? []).length, 0);
    characterization["WP6-b"] = "PASS";
  } finally { script = () => undefined; }
});

await test("WP6-c a commercial turn does not get a flexible card, and nothing is created", async () => {
  script = () => ({ goal: "BUY", ...englishPlan });
  try {
    const turn = await say(buyer, await conversation(buyer), "أبي أشتري جوال بـ 300 دينار");
    assert.equal(turn.payload.displaySurface, undefined);
    assert.equal((await db.select().from(orders).where(eq(orders.buyerId, buyer.id))).length, 0);
    assert.equal((await db.select().from(offers).where(eq(offers.sellerId, buyer.id))).length, 0);
    characterization["WP6-c"] = "PASS";
  } finally { script = () => undefined; }
});

await test("WP6-d a model-written jassim-card fence is neutralized, never drawn", async () => {
  script = () => ({ conversationalReply: "هذا العرض:\n```jassim-card\n{\"title\":\"جوال\",\"price\":\"1\"}\n```" });
  try {
    const turn = await say(buyer, await conversation(buyer), "اعطني مثال كيف تكتب بطاقة");
    assert.doesNotMatch(turn.body, /```jassim-card/);
    assert.match(turn.body, /```text/);
    assert.ok(onlyAdviceLabel(turn.blocks), JSON.stringify(turn.blocks).slice(0, 300));
    characterization["WP6-d"] = "PASS";
  } finally { script = () => undefined; }
});

await test("WP6-e (characterization, KNOWN GAP — Decision 1 deferred) a plan edit yields a new, unlinked plan card", async () => {
  // Intended (approved in principle): the edit updates the same plan identity with a higher revision.
  // Current behaviour, recorded as is: each turn builds a fresh snapshot card with no task identity.
  const conversationId = await conversation(buyer);
  script = () => englishPlan;
  const first = await say(buyer, conversationId, "أبي خطة أتعلم فيها الإنجليزية");
  script = () => ({ planCard: { ...englishPlan.planCard, steps: [{ title: "حدد مستواك" }, { title: "ساعة يوميًا ما عدا الجمعة" }, { title: "تدرب على المحادثة" }] } });
  try {
    const second = await say(buyer, conversationId, "خلها ساعة يوميًا وبدون الجمعة");
    for (const turn of [first, second]) {
      assert.ok(turn.payload.displaySurface, "a plan card is shown");
      assert.equal(turn.payload.card?.taskId, undefined, "KNOWN GAP: no plan identity");
      assert.equal(turn.payload.card?.taskSeq, undefined, "KNOWN GAP: no revision");
    }
    characterization["WP6-e"] = "KNOWN_GAP";
  } finally { script = () => undefined; }
});

after(async () => {
  console.log(`UNIVERSAL_CARDS_CHARACTERIZATION ${JSON.stringify(characterization)}`);
  server.close();
  await pool.end();
});
