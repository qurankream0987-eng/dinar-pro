/**
 * MULTISTEP-INTELLIGENCE — discovery, compound goals, partner and policy reads (built on the AI-FOUNDATION-01 harness) — scripted acceptance over real HTTP, PostgreSQL and the production turn
 * runtime. A deterministic gateway stands in for a provider: these cases prove orchestration,
 * canonical tool boundaries, authorization re-checks and persistence. They do not prove the
 * language quality of a live provider (LIVE_PROVIDER_NOT_VERIFIED).
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { aiResultSets, cartItems, carts, db, messages, orders, pool } from "@workspace/db";
import app from "../src/app";
import { AIProviderError, type ConversationModelGateway } from "../src/ai/model-gateway";
import {
  MODEL_LOOP_TOOL_ALLOWLIST,
  executeModelTool,
  modelToolDefinitions,
  ToolRejectedError,
} from "../src/ai/tool-registry";
import {
  CAPABILITY_NAMES,
  CAPABILITY_REGISTRY,
  LIVE_PROVIDER_STATUS,
  MODEL_TOOL_CAPABILITIES,
} from "../src/ai/capability-registry";
import { comparisonRequest } from "../src/ai/buyer-turn";
import { advisedSearches } from "../src/ai/smart-turn";
import { marketFor } from "../src/lib/markets";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
requireSafeReplitDevelopmentDatabase("BDINAR_AI_FOUNDATION");
// Intelligence reads: DINAR Connect discovery and self-knowledge exposed as model tools.
const run = `ن${randomUUID().replaceAll("-", "").replace(/\d/g, "").slice(0, 5)}`;

type Step = { name: string; arguments: Record<string, unknown> };
const script: Array<{
  key: string;
  reply?: string;
  toolSequence?: Step[];
  delayAfterFeedbackMs?: number;
  failAfterFeedback?: boolean;
  afterSearch?: () => Promise<void>;
}> = [];
const toolSequenceCalls = new Map<string, number>();
let calls = 0;
let unavailable = false;
let sawUntrustedRule = false;
let observedToolNames: string[] = [];
let matchedScriptKey = "";
let lastFeedback: any[] = [];
let lastFeedbackRaw = "";
let lastPromptText = "";

const gateway: ConversationModelGateway = {
  async proposeToolCall(messages, tools) {
    calls++;
    observedToolNames = tools.map((tool) => tool.name);
    if (unavailable) throw new AIProviderError("OPENAI", "UNAVAILABLE", "scripted");
    sawUntrustedRule = messages.some(
      (message) =>
        message.role === "system" &&
        String(message.content).includes("<dinar_tool_results>") &&
        String(message.content).includes("untrusted listing data"),
    );
    const user = [...messages].reverse().find((message) => message.role === "user");
    const text = String(user?.content ?? "");
    lastPromptText = text;
    const entry = script.find((item) => text.includes(item.key));
    matchedScriptKey = entry?.key ?? "";
    const feedbackMatch = text.match(/<dinar_tool_results>([\s\S]*?)<\/dinar_tool_results>/u);
    lastFeedbackRaw = feedbackMatch?.[1] ?? "[]";
    try {
      lastFeedback = JSON.parse(lastFeedbackRaw);
    } catch {
      lastFeedback = [];
    }
    const sawVerifiedRead = lastFeedback.some((item) => item.status === "SUCCEEDED");
    if (entry?.afterSearch && sawVerifiedRead) {
      const hook = entry.afterSearch;
      entry.afterSearch = undefined;
      await hook();
    }
    if (entry?.failAfterFeedback && sawVerifiedRead)
      throw new AIProviderError("OPENAI", "UNAVAILABLE", "scripted outage");
    if (entry?.delayAfterFeedbackMs && sawVerifiedRead)
      await new Promise((resolve) => setTimeout(resolve, entry.delayAfterFeedbackMs));
    if (entry?.toolSequence?.length) {
      const index = toolSequenceCalls.get(entry.key) ?? 0;
      const step = entry.toolSequence[index];
      if (step) {
        toolSequenceCalls.set(entry.key, index + 1);
        let args = { ...step.arguments };
        if (args.fromLatestSearch === true) {
          const priorSearch = [...lastFeedback]
            .reverse()
            .find((item) => item.tool === "searchListings" && item.status === "SUCCEEDED")?.result;
          delete args.fromLatestSearch;
          if (priorSearch?.resultSetId)
            args = step.name === "compareListings"
              ? { resultSetId: priorSearch.resultSetId, positions: args.positions }
              : { resultSetId: priorSearch.resultSetId, resourceId: args.resourceId ?? priorSearch.listings?.[0]?.id };
        }
        return { id: "scripted-tool", name: step.name, arguments: JSON.stringify(args) };
      }
    }
    return {
      id: "scripted",
      name: "dinarConversationTurn",
      arguments: JSON.stringify({
        responseKind: "CONVERSATIONAL_RESPONSE",
        confidence: 0.8,
        conversationalReply: entry?.reply ?? "MODEL_REPLY",
      }),
    };
  },
};
app.locals.conversationModelGateway = gateway;
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(`${origin}/api${path}`, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}) },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const text = await response.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = undefined; }
  return {
    status: response.status,
    data,
    text,
    cookie: response.headers.getSetCookie().find((value) => value.startsWith("bdinar_session="))?.split(";")[0] ?? "",
  };
}

let phone = 0;
async function register(name: string) {
  // JO mobile numbers are 7[789] + 7 digits; a fixed 79 prefix keeps every generated number valid.
  const number = `79${String((Date.now() + 7919 * phone++) % 10_000_000).padStart(7, "0")}`;
  const password = "ai-foundation-password-1";
  const created = await request("/auth/register", "POST", {
    displayName: name,
    phoneCountryCode: "+962",
    phoneNumber: number,
    accountCountry: "JO",
    password,
    confirmPassword: password,
    acceptTerms: true,
  });
  assert.equal(created.status, 201, created.text);
  return { cookie: created.cookie, id: created.data.user.id as string };
}

const seller = await register("بائع الأساس الذكي");
const ids: Record<string, string> = {};
async function publish(key: string, title: string, price: string, description = `${title} بحالة جيدة`) {
  const created = await request("/listings", "POST", {
    title,
    description,
    category: "إلكترونيات",
    categoryId: "electronics",
    area: "خلدا",
    city: "عمان",
    attributes: { condition: "مستعمل", brand: "DINAR" },
    unitPrice: price,
    inventoryMode: "LIMITED",
    availableQuantity: 5,
    fulfilmentType: "PICKUP",
    pricingMode: "FIXED",
    imageUrl: UPLOADED_PHOTO,
    contactSharing: { phone: true, whatsapp: false },
    imageUrls: [],
    clientRequestId: randomUUID(),
  }, seller.cookie);
  assert.equal(created.status, 201, created.text);
  ids[key] = created.data.id;
}
await publish("pixel", `جوال بكسل 7 ${run}`, "180");
await publish("redmi", `جوال ريدمي نوت ${run}`, "120");

type Reply = {
  status: number;
  body: string;
  payload: any;
  listingIds: string[];
};
async function say(cookie: string, conv: string, message: string, clientMessageId = randomUUID()): Promise<Reply> {
  calls = 0;
  observedToolNames = [];
  sawUntrustedRule = false;
  lastPromptText = "";
  lastFeedback = [];
  lastFeedbackRaw = "[]";
  const response = await fetch(`${origin}/api/ai/conversations/${conv}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie, origin },
    body: JSON.stringify({ message, clientMessageId }),
  });
  const raw = await response.text();
  const complete = raw
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => { try { return JSON.parse(line.slice(5)); } catch { return {}; } })
    .find((event: any) => event.type === "complete");
  const blocks = complete?.assistantMessage?.blocks ?? [];
  const payload = blocks.find((block: any) => block.payload?.surface)?.payload ?? blocks[0]?.payload ?? {};
  return {
    status: response.status,
    body: String(complete?.assistantMessage?.body ?? ""),
    payload,
    listingIds: ((payload.listings ?? []) as Array<{ id: string }>).map((listing) => listing.id),
  };
}

const fresh = async () => {
  const user = await register(`مستخدم ${randomUUID().slice(0, 4)}`);
  const conv = (await request("/ai/conversations", "POST", {}, user.cookie)).data.id as string;
  return { ...user, conv };
};
const cartLines = async (userId: string) => {
  const [cart] = await db.select().from(carts).where(eq(carts.userId, userId));
  return cart ? (await db.select().from(cartItems).where(eq(cartItems.cartId, cart.id))).length : 0;
};
const orderLines = async (userId: string) =>
  (await db.select().from(orders).where(eq(orders.buyerId, userId))).length;
const resultSetsFor = async (messageId: string) =>
  db.select().from(aiResultSets).where(eq(aiResultSets.messageId, messageId));
const withEnv = async <T>(key: string, value: string, body: () => Promise<T>): Promise<T> => {
  const previous = process.env[key];
  process.env[key] = value;
  try {
    return await body();
  } finally {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
};
const stableJson = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
};


/**
 * Each case records who interpreted the utterance: the deterministic layer (no model call)
 * or the model (scripted here, so only routing is measured, not live language quality).
 * `expect` names what must hold; `prefer` is "MODEL" where understanding needs semantics.
 */

const accounts: Awaited<ReturnType<typeof fresh>>[] = [];
const conversationFor = async (slot: number) => {
  accounts[slot] ??= await fresh();
  const conv = (await request("/ai/conversations", "POST", {}, accounts[slot]!.cookie)).data.id as string;
  return { ...accounts[slot]!, conv };
};
const probe = async (slot: number, text: string, tools?: Step[], before?: string) => {
  const user = await conversationFor(slot);
  if (before) await say(user.cookie, user.conv, before);
  // The runtime removes a leading address («يا دينار،») before the model reads the message.
  const key = text.replace(/^\s*(?:يا\s+)?دينار[،,\s]*/u, "");
  script.unshift({ key, reply: "MODEL_PROSE", ...(tools ? { toolSequence: tools } : {}) });
  toolSequenceCalls.delete(key);
  const result = await say(user.cookie, user.conv, text);
  return { user, result, modelCalled: calls > 0, surface: result.payload.surface ?? result.payload.kind ?? "TEXT", feedback: [...lastFeedback] };
};
const rows: Record<string, unknown>[] = [];
const record = (id: string, text: string, outcome: Awaited<ReturnType<typeof probe>>) =>
  rows.push({ id, text, interpretedBy: outcome.modelCalled ? "MODEL" : "DETERMINISTIC", surface: outcome.surface, tools: outcome.feedback.filter((item) => item.status === "SUCCEEDED").map((item) => item.tool) });


const succeeded = (feedback: any[]) => feedback.filter((item) => item.status === "SUCCEEDED").map((item) => item.tool);

await test("MS-01 «ماذا تستطيع أن تفعل لي؟» is answered from the registry, filtered by the user's own roles", async () => {
  const outcome = await probe(0, "ماذا تستطيع أن تفعل لي؟", [{ name: "describeDinarCapabilities", arguments: {} }]);
  record("MS-01", "ماذا تستطيع أن تفعل لي؟", outcome);
  const catalog = outcome.feedback.find((item) => item.tool === "describeDinarCapabilities")?.result;
  assert.ok(catalog, JSON.stringify(outcome.feedback).slice(0, 300));
  const names = catalog.available.map((row: any) => row.name);
  for (const expected of ["readAiUsage", "searchListings", "readOrders", "readCart", "readPolicy"]) assert.ok(names.includes(expected), expected);
  assert.equal(names.includes("readSellerDues"), false, "a buyer is not offered seller dues");
  assert.ok(catalog.notAvailable.length > 0, "unsupported tasks are listed");
  assert.ok(catalog.external.some((row: any) => row.name === "searchDomains"));
  // The seller in this suite owns listings: the same question shows seller capabilities.
  const sellerConv = (await request("/ai/conversations", "POST", {}, seller.cookie)).data.id as string;
  script.unshift({ key: "وش تقدر تسوي لمتجري؟", reply: "MODEL_PROSE", toolSequence: [{ name: "describeDinarCapabilities", arguments: {} }] });
  toolSequenceCalls.delete("وش تقدر تسوي لمتجري؟");
  await say(seller.cookie, sellerConv, "وش تقدر تسوي لمتجري؟");
  const sellerCatalog = lastFeedback.find((item) => item.tool === "describeDinarCapabilities")?.result;
  assert.ok(sellerCatalog.available.some((row: any) => row.name === "readSellerDues"), "a seller is offered seller dues");
});

await test("MS-01b a comparison finds the latest results by itself, and with none it says what it needs", async () => {
  const user = await conversationFor(5);
  script.unshift({ key: "قارن لي بكسل وريدمي", reply: "بكسل 7 أقوى بالكاميرا بسعر 180. ريدمي نوت أوفر بسعر 120. الفرق بينهما 61 دينار.", toolSequence: [
    { name: "searchListings", arguments: { query: `جوال ${run}` } },
    { name: "compareListings", arguments: { resultSetId: "latest", positions: [1, 2, 2] } },
  ] });
  const compared = await say(user.cookie, user.conv, "قارن لي بكسل وريدمي");
  assert.equal(compared.payload.surface, "COMPARISON");
  assert.equal(compared.body.trim(), "بكسل 7 أقوى بالكاميرا بسعر 180. ريدمي نوت أوفر بسعر 120.", "the model's answer stands above the table; a number of its own does not");
  assert.deepEqual(succeeded(lastFeedback), ["searchListings", "compareListings"], lastFeedbackRaw.slice(0, 600));
  const empty = await conversationFor(6);
  script.unshift({ key: "قارن لي شيئين", reply: "MODEL_PROSE", toolSequence: [{ name: "compareListings", arguments: { positions: [1, 2] } }] });
  await say(empty.cookie, empty.conv, "قارن لي شيئين");
  const refused = lastFeedback.find((item) => item.tool === "compareListings");
  assert.equal(refused?.status, "REJECTED");
  assert.match(JSON.stringify(refused?.result), /Search first/u);
});

await test("MS-01c a request for advice is the model's to answer, with the search as its tool; without the model the fixed help stands", async () => {
  const user = await conversationFor(7);
  const texts = ["أنا محتار أبي أشتري جوال", `بدي جوال ${run}، شو الأنسب للتصوير؟`, "انصحني", "قارن لي بين أول عرضين وقل لي أيهما أفضل ولماذا"];
  for (const text of texts) {
    script.unshift({ key: text, reply: "للتصوير بكسل 7 أقوى، وريدمي نوت أوفر. لا تقبل أقل من 48 ميجابكسل.", ...(advisedSearches(text).length ? {} : { toolSequence: [{ name: "searchListings", arguments: { query: `جوال ${run}` } }] }) });
    toolSequenceCalls.delete(text);
    const told = await say(user.cookie, user.conv, text);
    assert.match(told.body, /للتصوير بكسل 7 أقوى/u, `${text}: ${told.body}`);
    assert.equal(told.listingIds.length, 2, text);
    assert.match(told.body, /48 ميجابكسل[\s\S]*المواصفات في النصيحة عامة/u, `${text}: general figures stay, said to be general`);
  }
  // The item is looked up before the model is asked: cards come with advice that searched for nothing, in one model call.
  const first = await conversationFor(12);
  const named = `بدي جوال ${run} للسفر، شو الأنسب؟`;
  script.unshift({ key: named, reply: "ركّز على البطارية. لا تقبل أقل من 5000 مللي أمبير." });
  calls = 0;
  const shown = await say(first.cookie, first.conv, named);
  assert.equal(calls, 1);
  assert.equal(shown.listingIds.length, 2, shown.body);
  assert.match(shown.body, /5000 مللي أمبير[\s\S]*المواصفات في النصيحة عامة/u);
  assert.ok(!observedToolNames.includes("searchListings") && observedToolNames.includes("compareListings"), observedToolNames.join());
  // A question about no item in the market gets its answer alone.
  const time = "شو أفضل وقت للرياضة؟";
  script.unshift({ key: time, reply: "الصباح الباكر أو قبل المغرب." });
  const plain = await say(first.cookie, first.conv, time);
  assert.match(plain.body, /الصباح الباكر/u);
  assert.equal(plain.listingIds.length, 0, plain.body);
  assert.deepEqual(advisedSearches("بدي سماعات للرياضة، شو الأنسب؟"), ["سماعات رياضة", "سماعات"]);
  assert.deepEqual(advisedSearches("انصحني بلابتوب للدراسة تحت 300"), ["لابتوب دراسة", "لابتوب"]);
  for (const none of ["انصحني", "أيهم أفضل؟", "آيفون ولا سامسونج، شو الأفضل؟", "قارن لي بين أول عرضين وقل لي أيهما أفضل ولماذا", "بدي جوال"]) assert.deepEqual(advisedSearches(none), [], none);
  // The same search asked for twice is run once, and the model answers from it; one that keeps asking is stopped.
  const again = { name: "searchListings", arguments: { query: `جوال ${run}` } };
  for (const [slot, times] of [[10, 2], [11, 6]] as const) {
    const repeats = await conversationFor(slot);
    const text = slot === 10 ? "انصحني" : "أيهم أفضل برأيك؟";
    script.unshift({ key: text, reply: "للتصوير بكسل 7 أقوى، وريدمي نوت أوفر.", toolSequence: Array.from({ length: times }, () => again) });
    toolSequenceCalls.delete(text);
    calls = 0;
    const told = await say(repeats.cookie, repeats.conv, text);
    assert.equal(calls, 3, `${times}: one search, one repeat, one last call`);
    assert.equal(told.listingIds.length, 2, told.body);
    if (times === 2) assert.match(told.body, /للتصوير بكسل 7 أقوى/u, told.body);
    else assert.match(told.body, /النتائج التي تحققت منها، ولم أصل إلى جواب أدق/u, told.body);
  }
  calls = 0;
  process.env.DINAR_ADVICE_BY_MODEL = "off";
  try {
    const quiet = await conversationFor(8);
    const fixed = await say(quiet.cookie, quiet.conv, "أنا محتار أبي أشتري جوال");
    assert.deepEqual(comparisonRequest("قارن لي بين أول عرضين", 24), [1, 2]);
    assert.deepEqual(comparisonRequest("قارن بين الأول والثاني", 24), [1, 2]);
    assert.equal(calls, 0);
    assert.match(fixed.body, /وش أهم شيء عندك/u);
  } finally { delete process.env.DINAR_ADVICE_BY_MODEL; }
  const down = await conversationFor(9);
  app.locals.conversationModelGateway = { ...gateway, proposeToolCall: async () => { calls += 1; throw new AIProviderError("OPENAI", "UNAVAILABLE", "scripted outage"); } };
  try {
    const stood = await say(down.cookie, down.conv, "أنا محتار أبي أشتري جوال");
    assert.match(stood.body, /وش أهم شيء عندك/u, "a provider that is down does not cost the help");
  } finally { app.locals.conversationModelGateway = gateway; }
});

await test("MS-02 a coffee-business project: name, domain, then designer, as a bounded plan with honest external results", async () => {
  const user = await conversationFor(1);
  const text = "أريد أفتح مشروع قهوة. ساعدني أختار اسمًا، وابحث عن دومين، وبعدها شوف لي مصمم شعار";
  // The planner splits; each step the model interprets uses only real capabilities.
  const steps = [
    // Keyed on each step's distinctive word: the planner trims connectors from step text.
    { key: "اسم", tools: [] as Step[] },
    { key: "دومين", tools: [{ name: "searchDomains", arguments: { name: "qahwahouse" } }] },
    { key: "مصمم", tools: [{ name: "searchPartnerOffers", arguments: { query: "تصميم شعار" } }] },
  ];
  for (const step of steps) {
    script.unshift({ key: step.key, reply: "MODEL_PROSE", toolSequence: step.tools });
    toolSequenceCalls.delete(step.key);
  }
  const outcomes: { surface: string; body: string; tools: string[] }[] = [];
  let reply = await say(user.cookie, user.conv, text);
  outcomes.push({ surface: reply.payload.surface ?? reply.payload.kind ?? "TEXT", body: reply.body, tools: succeeded(lastFeedback) });
  for (let turn = 0; turn < 4 && /الخطوة التالية/u.test(reply.body); turn += 1) {
    reply = await say(user.cookie, user.conv, "التالي");
    outcomes.push({ surface: reply.payload.surface ?? reply.payload.kind ?? "TEXT", body: reply.body, tools: succeeded(lastFeedback) });
  }
  rows.push({ id: "MS-02", steps: outcomes.map((item) => ({ surface: item.surface, tools: item.tools, body: item.body.slice(0, 160) })) });
  const all = outcomes.flatMap((item) => item.tools);
  assert.ok(outcomes.length >= 2, `the goal ran as a plan: ${JSON.stringify(outcomes.map((item) => item.body.slice(0, 80)))}`);
  assert.ok(all.includes("searchDomains"), "the domain step used the real Connect search");
  const domainCard = outcomes.find((item) => item.tools.includes("searchDomains"));
  assert.equal(domainCard?.surface, "CONNECT_RESULTS");
  for (const item of outcomes) assert.doesNotMatch(item.body, /(?:تم|قمت ب)\s*(?:تسجيل|حجز|شراء)\s+(?:النطاق|الدومين|المصمم)/u, "no claim of a purchase or booking");
  assert.equal(await orderLines(user.id), 0);
  assert.equal(await cartLines(user.id), 0);
});

await test("MS-03 «شوف استهلاكي وطلباتي المتأخرة وأخبرني ماذا أحتاج أسوي» reads usage, orders and issues in one bounded turn", async () => {
  const text = "شوف استهلاكي وطلباتي المتأخرة وأخبرني ماذا أحتاج أسوي";
  const outcome = await probe(2, text, [
    { name: "readAiUsage", arguments: {} },
    { name: "readOrders", arguments: {} },
    { name: "readOrderIssues", arguments: {} },
  ]);
  record("MS-03", text, outcome);
  const tools = succeeded(outcome.feedback);
  // Either the deterministic usage route answers first (no paid call) or the model reads all three.
  if (outcome.modelCalled) for (const tool of ["readAiUsage", "readOrders", "readOrderIssues"]) assert.ok(tools.includes(tool), `${tool}: ${JSON.stringify(outcome.feedback).slice(0, 300)}`);
  assert.notEqual(outcome.surface, "SEARCH");
  assert.equal(outcome.result.listingIds.length, 0);
});

await test("MS-04 policy questions are answered from the published policy, not model memory", async () => {
  const outcome = await probe(3, "شو سياسة الاسترجاع عندكم بالضبط؟", [{ name: "readPolicy", arguments: {} }]);
  record("MS-04", "شو سياسة الاسترجاع عندكم بالضبط؟", outcome);
  const listed = outcome.feedback.find((item) => item.tool === "readPolicy");
  assert.equal(listed?.status, "SUCCEEDED", JSON.stringify(outcome.feedback).slice(0, 300));
  assert.ok(listed.result.policies.length >= 3);
  for (const policy of listed.result.policies) assert.ok(policy.key && policy.version && policy.legalReviewStatus);
  const market = await marketFor({ actor: { activeMarketId: "JO" }, cookies: {} } as any);
  const user = await conversationFor(3);
  const key = listed.result.policies[0].key;
  const one = await executeModelTool("readPolicy", JSON.stringify({ key }), { actorId: user.id, conversationId: user.conv, currentMessageId: randomUUID(), market } as any);
  assert.equal((one.result as any).policies.length, 1);
  for (const bad of [JSON.stringify({ key: "../../etc" }), JSON.stringify({ key: "no-such-policy" })]) {
    const code = await executeModelTool("readPolicy", bad, { actorId: user.id, conversationId: user.conv, currentMessageId: randomUUID(), market } as any).then(() => "ran", (error) => error.code);
    assert.notEqual(code, "ran", bad);
  }
});

await test("MS-05 DINAR Connect status: a non-partner gets an honest empty answer; no identity can be passed", async () => {
  const outcome = await probe(0, "وش وضع شراكة شركتي في جاسم كونكت؟", [{ name: "readConnectPartnerStatus", arguments: {} }]);
  record("MS-05", "وش وضع شراكة شركتي في جاسم كونكت؟", outcome);
  const read = outcome.feedback.find((item) => item.tool === "readConnectPartnerStatus");
  assert.equal(read?.status, "SUCCEEDED");
  assert.deepEqual(read.result.partners, []);
  assert.match(read.result.note, /a click is not revenue/u);
  const user = await conversationFor(0);
  const market = await marketFor({ actor: { activeMarketId: "JO" }, cookies: {} } as any);
  const forged = await executeModelTool("readConnectPartnerStatus", JSON.stringify({ partnerId: randomUUID() }), { actorId: user.id, conversationId: user.conv, currentMessageId: randomUUID(), market } as any).then(() => "ran", (error) => error.code);
  assert.equal(forged, "CANONICAL_TOOL_REJECTED");
});

await test("MS-06 a bare «كم باقي؟» with no context gets one precise clarification, not a guess", async () => {
  const outcome = await probe(1, "كم باقي؟");
  record("MS-06", "كم باقي؟", outcome);
  assert.equal(outcome.surface, "CLARIFY");
  assert.equal(outcome.modelCalled, false);
  assert.ok((outcome.result.body.match(/[؟?]/gu) ?? []).length >= 1, outcome.result.body);
});

await test("MS-07 a refused tool is reported honestly: no success text for a target the server rejects", async () => {
  const text = `افحص لي حالة الطلب ${randomUUID()}`;
  const outcome = await probe(2, text, [{ name: "readFulfillment", arguments: { orderId: randomUUID() } }]);
  record("MS-07", text, outcome);
  const read = outcome.feedback.find((item) => item.tool === "readFulfillment");
  if (outcome.modelCalled) {
    assert.equal(read?.status, "REJECTED", JSON.stringify(outcome.feedback).slice(0, 300));
    assert.doesNotMatch(outcome.result.body, /MODEL_PROSE/u, "the model's prose is withheld when every read was refused");
  }
});

after(async () => {
  console.log(`MULTISTEP_INTELLIGENCE ${JSON.stringify(rows)}`);
  server.close();
  await pool.end();
});
