/** Audit 2027-01-02, items A-D and F: what each message pays for. No network, no model, no database. */
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { stableToolOrder } from "../src/ai/lean-tools";
import { interpretWithModel, MODEL_TOOL, modelMessagesFor } from "../src/ai/model-turn";
import { isSmallTalk } from "../src/ai/small-talk";
import { needsModelReading } from "../src/ai/personal-context-service";
import { cachedGuestAnswer, clearGuestAnswerCache, guestAnswerKey, keepGuestAnswer } from "../src/ai/guest-answer-cache";
import { callLedgerFields, startCallLedger, turnCost } from "../src/ai/call-ledger";

const FLAGS = ["DINAR_STABLE_PREFIX", "DINAR_SHORT_SMALL_TALK", "DINAR_LEAN_PROMPT", "DINAR_GUEST_ANSWER_CACHE"];
afterEach(() => { for (const flag of FLAGS) delete process.env[flag]; clearGuestAnswerCache(); });
const tool = (name: string) => ({ name, description: name, parameters: { type: "object", properties: {} } }) as any;
const names = (tools: { name: string }[]) => tools.map((item) => item.name);
const system = (context: any, message = "كيف أزرع النعناع؟") => String(modelMessagesFor(message, context)[0]!.content);

test("B: two turns that differ in tools or situation open with the same text; nothing is lost", () => {
  const some = [tool("searchListings"), tool("readOrders"), tool("findConnectTools"), tool("compareListings")];
  const other = [tool("getResource"), tool("readCart"), tool("searchListings"), tool("searchWeb")];
  assert.deepEqual(names(stableToolOrder(some, MODEL_TOOL)), ["dinarConversationTurn", "searchListings", "readOrders", "findConnectTools", "compareListings"]);
  assert.deepEqual(names(stableToolOrder(other, MODEL_TOOL)).slice(0, 2), ["dinarConversationTurn", "searchListings"]);
  for (const lean of ["", "true"]) {
    if (lean) process.env.DINAR_LEAN_PROMPT = lean;
    const cases: any[] = [{}, { modelTools: some }, { canonicalRequests: true }, { userPlace: null }, { sellerListing: { dinarRecord: {}, sellerProvided: { title: "هاتف", description: "مستعمل", attributes: {} }, claimCheck: [] } }, { toolFeedback: [{ tool: "readWebPage", status: "SUCCEEDED" }] }];
    const before = cases.map((context) => modelMessagesFor("كيف أزرع النعناع؟", context).filter((item) => item.role === "system").flatMap((item) => String(item.content).split("\n")).sort());
    process.env.DINAR_STABLE_PREFIX = "on";
    assert.equal(new Set(cases.map((context) => system(context))).size, 1, `one opening${lean}`);
    const after = cases.map((context) => modelMessagesFor("كيف أزرع النعناع؟", context).filter((item) => item.role === "system").flatMap((item) => String(item.content).split("\n")).sort());
    assert.deepEqual(after, before, "the same instructions, only moved");
    delete process.env.DINAR_STABLE_PREFIX;
  }
});

test("C: a second call reads interests only from words about oneself", () => {
  const stated = { DINAR_INTEREST_READ: "stated" } as any;
  for (const text of ["بحب الأفلام الوثائقية", "أنا مهتم بالفلك", "هوايتي صيد السمك", "بلعب شطرنج كل يوم", "I enjoy chess"]) assert.equal(needsModelReading(text, stated), true, text);
  for (const text of ["كم سعر التوصيل", "بدي 10 كراتين ماء", "ورجيني طلبيتي", "لا، رجّعهم 10", "الطلب وصلني ناقص"]) {
    assert.equal(needsModelReading(text, stated), false, text);
    assert.equal(needsModelReading(text, {} as any), true, `${text} (off: as before)`);
  }
});

test("D: small talk carries a short instruction and a three-field answer; anything more is an ordinary turn", async () => {
  for (const text of ["مرحبا", "شكرا جاسم", "كيفك؟", "مرحبا، كيف حالك", "شلونك يا جاسم", "مع السلامة", "تصبح على خير"]) assert.equal(isSmallTalk(text), true, text);
  for (const text of ["مرحبا، بدي كرسي", "كيفك بالطبخ", "كيف الحال بالسوق اليوم", "نعم", "تمام", "طيب"]) assert.equal(isSmallTalk(text), false, text);
  const sent: { chars: number; fields: number }[] = [];
  const gateway = { async proposeToolCall(messages: any, tools: any) {
    sent.push({ chars: JSON.stringify({ messages, tools }).length, fields: Object.keys(tools.at(-1).parameters.properties).length });
    return { id: "1", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 1, conversationalReply: "أهلًا فيك" }) };
  } } as any;
  await interpretWithModel(gateway, "كيفك؟", {});
  process.env.DINAR_SHORT_SMALL_TALK = "on";
  const answer = await interpretWithModel(gateway, "كيفك؟", {});
  assert.ok(answer.ok && answer.turn.conversationalReply === "أهلًا فيك");
  assert.equal(sent[1]!.fields, 3);
  assert.ok(sent[1]!.chars < 2_500 && sent[0]!.chars > 20_000, JSON.stringify(sent));
  await interpretWithModel(gateway, "كيفك؟", { pendingAction: { action: "CONFIRM", review: ["x"] } } as any);
  assert.ok(sent[2]!.chars > 20_000, "an open review keeps every instruction");
});

test("F: one general answer serves the next visitor with the same words, never a personal or moving one", () => {
  const ask = (message: string, more: object = {}) => guestAnswerKey({ message, marketId: "JO", firstMessage: true, ...more });
  assert.equal(ask("كيف أزرع النعناع في البيت؟"), undefined, "off by default");
  process.env.DINAR_GUEST_ANSWER_CACHE = "on";
  const key = ask("كيف أزرع النعناع في البيت؟")!;
  keepGuestAnswer(key, "في أصيص");
  assert.equal(cachedGuestAnswer(ask("كيف أزرع  النعناع في البيت؟")), "في أصيص");
  assert.equal(cachedGuestAnswer(ask("كيف أزرع النعناع في البيت؟", { marketId: "SA" })), undefined);
  assert.equal(cachedGuestAnswer(ask("كيف أزرع الريحان في البيت؟")), undefined);
  assert.equal(cachedGuestAnswer(key, Date.now() + 7 * 60 * 60_000), undefined, "six hours");
  assert.ok(ask("كيف أختار شاشة الكمبيوتر"), "«كم» inside a word is not a price");
  for (const text of ["كم سعر الذهب اليوم", "شو آخر الأخبار", "اسمي سامر شو معناه", "رقمي 0790000000", "انا عندي سكري شو آكل"]) assert.equal(ask(text), undefined, text);
  assert.equal(ask("كيف أزرع النعناع في البيت؟", { firstMessage: false }), undefined);
});

test("A: a turn knows how many calls it made and for what", async () => {
  startCallLedger();
  assert.deepEqual(callLedgerFields(), { modelCalls: 0 });
  const gateway = { async proposeToolCall() { return { id: "1", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 1, conversationalReply: "نعم" }) }; } } as any;
  await interpretWithModel(gateway, "ما هو الكسوف؟", {});
  assert.deepEqual(callLedgerFields(), { modelCalls: 1, modelCallKinds: ["dinarConversationTurn"] });
});

test("A: what a turn used is told only where the live journeys are switched on", async () => {
  startCallLedger();
  const usage = { inputTokens: 900, cachedInputTokens: 600, outputTokens: 40 };
  const gateway = { async proposeToolCall() { return { id: "1", name: "dinarConversationTurn", usage, arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 1, conversationalReply: "نعم" }) }; } } as any;
  await interpretWithModel(gateway, "ما هو الكسوف؟", {});
  assert.equal(turnCost({}), undefined);
  assert.deepEqual(turnCost({ DINAR_COST_REPORT: "on" }), { calls: 1, input: 900, cached: 600, output: 40 });
});
