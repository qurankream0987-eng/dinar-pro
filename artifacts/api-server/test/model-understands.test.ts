/**
 * The model reads what no fixed phrase matched and restates it as one of Jassim's own commands
 * (HYBRID): the bird, a temporary offer, a promotion, Connect. The scripted gateway stands in for the
 * provider, so this proves the routing and its safety, not a real model's language quality.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { FREE_ROUTING_POLICY_VERSION } from "../src/ai/free-model-policy";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { aiModelPrices, db, offers, pool } from "@workspace/db";
import app from "../src/app";
import { AIProviderError, type ConversationModelGateway } from "../src/ai/model-gateway";
import { CANONICAL_REQUEST_INSTRUCTION, canonicalRequestProblem } from "../src/ai/routing-mode";
import { canonicalOfferQuestion, durationsSaid, listingSaid, newAmountSaid, offerAnswer, oldPriceSaid } from "../src/ai/canonical-offer";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { uploadListingPhoto } from "./listing-photo-fixture";

// Contact-first release: this suite exercises the dormant cart/checkout module (owner decision 05/12).
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
process.env.VITE_BDINAR_COMMERCE_MODE = "CHECKOUT"; // the web build offers the dormant cart too

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const run = `ن${randomUUID().replaceAll("-", "").replace(/\d/g, "").slice(0, 5)}`;
const FREE_MODEL_PROVIDER = "OPENROUTER";
const FREE_MODEL = `fixture/model-native-free-${randomUUID().replaceAll("-", "").slice(0, 8)}`;
process.env.DINAR_APPROVED_FREE_OPENROUTER_MODELS = FREE_MODEL;
// These suites test strict free-model routing (policy B), so they activate the versioned policy
// for this process only; COMPAT (policy A) is covered in free-routing-activation.test.ts.
process.env.DINAR_FREE_ROUTING_POLICY = `${FREE_ROUTING_POLICY_VERSION}:enforce:${process.env.DINAR_DEPLOYMENT_ENV?.trim().toLowerCase() || "development"}`;
await db.insert(aiModelPrices).values({
  id: randomUUID(),
  provider: FREE_MODEL_PROVIDER,
  model: FREE_MODEL,
  version: 1,
  currencyCode: "USD",
  inputPerMillionMicros: 0,
  outputPerMillionMicros: 0,
  source: "CONTRACT",
  sourceReference: "scripted test fixture; no provider call",
  effectiveFrom: new Date(Date.now() - 60_000),
});

/** What the scripted «model» answers for a message containing the key. */
const script: Array<{
  key: string;
  canonical?: string;
  reply?: string;
  plannedSteps?: string[];
  toolSequence?: Array<{ name: string; arguments: Record<string, unknown> }>;
}> = [];
const toolSequenceCalls = new Map<string, number>();
let calls = 0;
/** What the scripted model reads in a message, and what each read was given. */
const commands: Array<{ key: string; command: string; listing?: number; newPrice?: number; percent?: number; days?: number }> = [];
const reads: Array<{ sellerListings: string[]; earlier: string[]; latestMessage: string }> = [];
let refuseReads = 0;
let silentReads = 0;
let sawInstruction = false;
let sawToolFeedback = false;
let sawUntrustedToolFeedbackRule = false;
let observedToolNames: string[] = [];
let matchedScriptKey = "";
let unavailable = false;
const gateway: ConversationModelGateway = {
  providerInfo: { provider: FREE_MODEL_PROVIDER, requestedModel: FREE_MODEL },
  async proposeToolCall(messages, tools, options) {
    // The small command read (command-reader.ts) is scripted and counted on its own.
    if (tools[0]?.name === "jassimCommand") {
      reads.push(JSON.parse(String(messages.at(-1)!.content)));
      if (silentReads-- > 0) await new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(new AIProviderError(FREE_MODEL_PROVIDER, "TIMEOUT", FREE_MODEL)), { once: true }));
      if (refuseReads-- > 0) throw new AIProviderError(FREE_MODEL_PROVIDER, "UNAVAILABLE", FREE_MODEL);
      const command = commands.find((item) => reads.at(-1)!.latestMessage.includes(item.key));
      return { id: "read", name: "jassimCommand", arguments: JSON.stringify(command ? { ...command, key: undefined } : { command: "NONE" }), provider: FREE_MODEL_PROVIDER, requestedModel: FREE_MODEL, actualModel: FREE_MODEL };
    }
    calls++;
    observedToolNames = tools.map((tool) => tool.name);
    if (unavailable) throw new AIProviderError(FREE_MODEL_PROVIDER, "UNAVAILABLE", FREE_MODEL);
    sawInstruction = messages.some((message) => message.role === "system" && String(message.content).includes(CANONICAL_REQUEST_INSTRUCTION));
    const user = [...messages].reverse().find((message) => message.role === "user");
    const text = String(user?.content ?? "");
    const entry = script.find((item) => text.includes(item.key));
    matchedScriptKey = entry?.key ?? "";
    const feedbackMatch = text.match(/<dinar_tool_results>([\s\S]*?)<\/dinar_tool_results>/u);
    let feedback: any[] = [];
    try { feedback = JSON.parse(feedbackMatch?.[1] ?? "[]"); } catch { feedback = []; }
    if (feedback.length) sawToolFeedback = true;
    sawUntrustedToolFeedbackRule = messages.some((message) =>
      message.role === "system" &&
      String(message.content).includes("<dinar_tool_results>") &&
      String(message.content).includes("untrusted listing data"),
    );
    if (entry?.toolSequence?.length) {
      const index = toolSequenceCalls.get(entry.key) ?? 0;
      const step = entry.toolSequence[index];
      if (step) {
        toolSequenceCalls.set(entry.key, index + 1);
        let args = step.arguments;
        if (step.name === "getResource" && args.fromLatestSearch === true) {
          const priorSearch = [...feedback].reverse().find((item) => item.tool === "searchListings" && item.status === "SUCCEEDED")?.result;
          const first = priorSearch?.listings?.[0];
          if (priorSearch?.resultSetId && first?.id)
            args = { resultSetId: priorSearch.resultSetId, resourceId: first.id };
        }
        return {
          id: "scripted-tool",
          name: step.name,
          arguments: JSON.stringify(args),
          provider: FREE_MODEL_PROVIDER,
          requestedModel: FREE_MODEL,
          actualModel: FREE_MODEL,
        };
      }
    }
    return {
      id: "scripted",
      name: "dinarConversationTurn",
      arguments: JSON.stringify({
        responseKind: entry?.canonical ? "SEARCH_INTENT" : "CONVERSATIONAL_RESPONSE",
        confidence: 0.8,
        conversationalReply: entry?.reply ?? "MODEL_REPLY",
        ...(entry?.canonical ? { canonicalRequest: entry.canonical } : {}),
        ...(entry?.plannedSteps ? { plannedSteps: entry.plannedSteps } : {}),
      }),
      provider: FREE_MODEL_PROVIDER,
      requestedModel: FREE_MODEL,
      actualModel: FREE_MODEL,
    };
  },
};
app.locals.conversationModelGateway = gateway;
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

let authIpSequence = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  const response = await fetch(`${origin}/api${path}`, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}), ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.51.${Math.floor(authIpSequence / 250)}.${(authIpSequence++ % 250) + 1}` } : {}) },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const text = await response.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = undefined; }
  return { status: response.status, data, text, cookie: response.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
let phone = 0;
async function register(name: string) {
  const number = `79${((Date.now() + 5113 * phone++) % 1_000_000).toString().padStart(6, "0")}${phone % 10}`;
  const password = "model-native-password-1";
  const created = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber: number, accountCountry: "JO", password, confirmPassword: password, acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  return { cookie: created.cookie, id: created.data.user.id as string };
}
const seller = await register("بائع التوجيه");
const ids: Record<string, string> = {};
async function publish(key: string, title: string, price: string) {
  const created = await request("/listings", "POST", {
    title, description: `${title} بحالة جيدة`, category: "إلكترونيات", categoryId: "electronics", area: "خلدا", city: "عمان",
    attributes: { condition: "مستعمل" }, unitPrice: price, inventoryMode: "LIMITED", availableQuantity: 2, fulfilmentType: "PICKUP",
    pricingMode: "FIXED", imageUrl: await uploadListingPhoto(`${origin}/api`, seller.cookie), imageUrls: [], contactSharing: { phone: true, whatsapp: false }, clientRequestId: randomUUID(),
  }, seller.cookie);
  assert.equal(created.status, 201, created.text);
  ids[key] = created.data.id;
}
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
process.env.DINAR_BIRD_ON_REQUEST = "true";
process.env.DINAR_CONNECT_ENABLED = "true";
await publish("dishdasha", `دشداشة أصلية ${run}`, "10");
await publish("headphones", `سماعة صغيرة ${run}`, "2");

type Reply = { status: number; tool?: string; body: string; payload: any; listingIds: string[]; routed?: string };
async function say(cookie: string, conv: string, message: string, clientMessageId = randomUUID()): Promise<Reply> {
  const response = await fetch(`${origin}/api/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie, origin }, body: JSON.stringify({ message, clientMessageId }) });
  const raw = await response.text();
  const complete = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => { try { return JSON.parse(line.slice(5)); } catch { return {}; } }).find((event: any) => event.type === "complete");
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
const withMode = async <T>(mode: string | undefined, body: () => Promise<T>): Promise<T> => {
  const previous = process.env.DINAR_AI_ROUTING_MODE;
  if (mode === undefined) delete process.env.DINAR_AI_ROUTING_MODE;
  else process.env.DINAR_AI_ROUTING_MODE = mode;
  try {
    return await body();
  } finally {
    if (previous === undefined) delete process.env.DINAR_AI_ROUTING_MODE;
    else process.env.DINAR_AI_ROUTING_MODE = previous;
  }
};
const sellerConversation = async () => (await request("/ai/conversations", "POST", {}, seller.cookie)).data.id as string;
const offerOf = async (id: string) => ((await db.select().from(offers).where(eq(offers.id, id)))[0]!.data as { temporaryOffer?: unknown }).temporaryOffer ?? null;
/** The seller's words, the command a model restates them as, in a new HYBRID conversation. */
async function understood(message: string, canonical: string, conv?: string) {
  script.unshift({ key: message, canonical });
  calls = 0;
  const reply = await withMode("HYBRID", async () => say(seller.cookie, conv ?? (await sellerConversation()), message));
  return reply;
}

const dishdasha = `دشداشة أصلية ${run}`;
const headphones = `سماعة صغيرة ${run}`;

test("MU-01 a temporary offer in the seller's own words opens the ordinary review and changes nothing", async () => {
  const first = await understood(`خليه بدل عشرة 6 لمدة سبع أيام على ${dishdasha}`, `عرض بـ6 على ${dishdasha} لمدة 7 أيام`);
  assert.equal(calls, 1);
  assert.match(first.payload.managementPreview?.afterValue ?? "", /6\.000 بدل 10\.000 \(خصم 40%\)/u, first.body);
  const second = await understood(`${headphones} بدي عليها عرض بدل دينارين صار بدينار لمدة أسبوع`, `عرض بـ1 على ${headphones} لمدة 7 أيام`);
  assert.equal(calls, 1, "the listing it finds as a search is no answer");
  assert.match(second.payload.managementPreview?.afterValue ?? "", /1\.000 بدل 2\.000 \(خصم 50%\)/u, second.body);
  assert.equal(await offerOf(ids.dishdasha!), null);
  assert.equal(await offerOf(ids.headphones!), null);
});

test("MU-02 the numbers are the seller's: what was not said is asked, and the answer completes the offer", async () => {
  const invented = await understood(`نزلي سعر ${dishdasha} شوي كم يوم`, `خصم 20% على ${dishdasha} لمدة 3 أيام`);
  assert.match(invented.body, /كم السعر الجديد أو نسبة الخصم/u);
  assert.equal(invented.payload.managementPreview, undefined);
  const conv = await sellerConversation();
  const noDays = await understood(`${headphones} بدي عليها عرض بدل دينارين صار بدينار`, `عرض بـ1 على ${headphones} لمدة 7 أيام`, conv);
  assert.match(noDays.body, /كم يومًا/u, "a duration the model filled in is asked for");
  const answered = await understood("سبع أيام", `عرض بـ1 على ${headphones} لمدة 7 أيام`, conv);
  assert.match(answered.payload.managementPreview?.afterValue ?? "", /1\.000 بدل 2\.000/u, answered.body);
  const unnamed = await understood("بدي عرض بدل عشرة ستة لمدة يومين", "عرض بـ6 لمدة يومين");
  assert.match(unnamed.body, /على أي إعلان/u);
  assert.equal(await offerOf(ids.headphones!), null);
});

test("MU-03 the bird, a promotion and Connect open their own cards from any wording", async () => {
  const bird = await understood("نادي عالعصفور تبعك", "جاسم الطائر");
  assert.equal(bird.payload.surface, "PROMOTION", bird.body);
  assert.match(bird.body, /حملات جاسم الطائر/u);
  const promote = await understood("خلي هالعصفور يلف ببضاعتي عالناس", "روّج لي بجاسم الطائر");
  assert.equal(promote.payload.promotion?.jassimBird?.kind, "PICK_LISTING", promote.body);
  const store = await understood("خل الناس تشوف محلي اكثر", "روّج لمتجري");
  assert.equal(store.payload.surface, "PROMOTION", store.body);
  const connect = await understood("ودي اشبك محلي معكم", "اربط متجري");
  assert.match(connect.body, /راجع الربط قبل إنشائه/u, "a review only");
});

test("MU-04 the model never launches a campaign or confirms for the seller, and LEGACY is unchanged", async () => {
  for (const canonical of ["روّج", "روّج الحملة", "أطلق الحملة", "نعم", "اعتمد"]) assert.equal(canonicalRequestProblem(canonical, "يلا مشيها", "jo"), "DECISION", canonical);
  for (const canonical of ["روّج لي بجاسم الطائر", "روّج لمتجري", "عرض بـ6 لمدة 7 أيام"]) assert.equal(canonicalRequestProblem(canonical, "كلام آخر", "jo"), undefined, canonical);
  const launched = await understood("يلا مشيها", "روّج");
  assert.equal(launched.body, "MODEL_REPLY");
  script.unshift({ key: "وين هالعصفور راح", canonical: "جاسم الطائر" });
  const legacy = await withMode(undefined, async () => say(seller.cookie, await sellerConversation(), "وين هالعصفور راح"));
  assert.notEqual(legacy.payload.surface, "PROMOTION", legacy.body);
});

test("MU-05 which numbers count as the seller's", () => {
  const ask = (canonical: string, ...words: string[]) => canonicalOfferQuestion(canonical, words)?.ask;
  assert.equal(ask("خصم 40% على الدشداشة لمدة 7 أيام", "بدل عشرة خليه 6 لمدة سبع ايام"), undefined, "computed from the two prices");
  assert.equal(ask("خصم 50% على الكنبة لمدة أسبوعين", "نص السعر على الكنبة اسبوعين"), undefined);
  assert.equal(ask("عرض بـ25 على الكنبة لمدة يومين", "الكنبة بخمسة وعشرين يومين"), undefined);
  assert.equal(ask("عرض بـ5 على آيفون 13 لمدة يوم", "عرض على ايفون 13 ليوم"), "AMOUNT", "a number in the name is not a price");
  assert.equal(ask("خصم 30% على الكنبة لمدة 7 أيام", "خصم 40% على الكنبة لمدة 7 أيام"), "AMOUNT");
  assert.equal(ask("خصم 40% على الكنبة", "خصم 40% على الكنبة"), "DURATION");
  assert.equal(ask("غير سعر الكنبة إلى 80", "نزل الكنبة لثمانين"), undefined);
  assert.equal(ask("غير سعر الكنبة إلى 80", "نزل الكنبة شوي"), "AMOUNT");
  assert.equal(ask("ابحث عن جوال بأقل من 100 دينار", "بدي جوال رخيص"), undefined, "not an offer");
});

/** The command a small read names in this message, by the listing's own number in the list it was given. */
async function read(message: string, command: Omit<(typeof commands)[number], "key" | "listing"> & { listing?: string }, conv?: string) {
  const { listing, ...rest } = command;
  // The list is newest first: headphones were published last.
  commands.unshift({ key: message, ...rest, ...(listing ? { listing: listing === headphones ? 1 : 2 } : {}) });
  calls = 0;
  reads.length = 0;
  return withMode("HYBRID", async () => say(seller.cookie, conv ?? (await sellerConversation()), message));
}

test("MU-06 a small read names the command and the listing: no full conversation call", async () => {
  const offer = await read("السماعة بدي عليه عرض بدل 2 صار 1 لمدة أسبوع", { command: "OFFER", listing: headphones, newPrice: 1, days: 7 });
  assert.match(offer.payload.managementPreview?.afterValue ?? "", /1\.000 بدل 2\.000/u, offer.body);
  assert.deepEqual([calls, reads.length], [0, 1]);
  assert.deepEqual(reads[0]!.sellerListings, [`1. ${headphones}`, `2. ${dishdasha}`], "only the seller's own listings");
  const bird = await read("ابغى الطير مالكم يلف ببضاعتي على الناس", { command: "BIRD_PROMOTE" });
  assert.equal(bird.payload.promotion?.jassimBird?.kind, "PICK_LISTING", bird.body);
  const named = await read("خلي الطير ياخذ الدشداشه عالناس", { command: "BIRD_PROMOTE", listing: dishdasha });
  assert.notEqual(named.payload.promotion?.jassimBird?.kind, "PICK_LISTING", named.body);
  assert.match(JSON.stringify(named.payload), new RegExp(dishdasha, "u"));
  const item = await read("ودي الناس تشوف اعلان السماعة اكثر", { command: "PROMOTE_ITEM", listing: headphones });
  assert.equal(item.payload.surface, "PROMOTION", item.body);
  // This database has no ad prices, so no product card can open (that is ads-ready-offer ARO-01).
  assert.doesNotMatch(item.body, /أي منتج/u, "the listing it named is not asked for again");
  assert.equal(calls, 0);
  assert.equal(await offerOf(ids.headphones!), null);
});

test("MU-07 what the seller did not say is asked, and a short answer completes it", async () => {
  const conv = await sellerConversation();
  const vague = await read("عاوز انزل تمن الدشداشة بتاعتي شوية", { command: "OFFER", listing: dishdasha, percent: 10, days: 3 }, conv);
  assert.match(vague.body, /كم السعر الجديد/u, "a price the model filled in is not taken");
  const amount = await read("ثمانية", { command: "OFFER", listing: dishdasha, newPrice: 8 }, conv);
  assert.match(amount.body, /كم يومًا/u);
  const days = await read("سبع أيام", { command: "OFFER", listing: dishdasha, newPrice: 8, days: 7 }, conv);
  assert.match(days.payload.managementPreview?.afterValue ?? "", /8\.000 بدل 10\.000/u, days.body);
  assert.match(reads[0]!.earlier.join("\n"), /ثمانية/u);
  assert.equal(await offerOf(ids.dishdasha!), null);
});

test("MU-08 a refused read is asked once more; a second refusal, a search and a visitor cost nothing extra", async () => {
  refuseReads = 1;
  const again = await read("طيركم هالحلو نبي نشوفه", { command: "BIRD_CAMPAIGNS" });
  assert.match(again.body, /حملات جاسم الطائر/u);
  assert.equal(reads.length, 2);
  refuseReads = 2;
  const refused = await read("طيركم الجميل نبي نشوفه", { command: "BIRD_CAMPAIGNS" });
  assert.equal(refused.status, 200);
  assert.equal(reads.length, 2);
  refuseReads = 0;
  await read(`ابحث عن ${headphones}`, { command: "OFFER" });
  assert.equal(reads.length, 0, "a plain search never waits for a read");
  const buyer = await fresh();
  commands.unshift({ key: "بدي عرض حلو على خزانة خشب", command: "OFFER", newPrice: 5, days: 7 });
  const other = await withMode("HYBRID", async () => say(buyer.cookie, buyer.conv, "بدي عرض حلو على خزانة خشب"));
  assert.doesNotMatch(other.body, /على أي إعلان|كم السعر الجديد/u, "someone who sells nothing is not asked about an offer");
});

test("MU-09 a slow read is asked again beside it; when nothing answers, the seller is told and nothing is waited for twice", async () => {
  silentReads = 1;
  let started = Date.now();
  const slow = await read("السماعة بدي عليها عرض بدل دينارين صار بدينار أسبوع واحد", { command: "OFFER", listing: headphones, newPrice: 1, days: 7 });
  assert.match(slow.payload.managementPreview?.afterValue ?? "", /1\.000 بدل 2\.000/u, slow.body);
  assert.equal(reads.length, 2);
  assert.ok(Date.now() - started < 4_000);
  silentReads = 2;
  started = Date.now();
  const none = await read("السماعة بدي عليها عرض بدل دينارين صار بدينار لأسبوع كامل", { command: "OFFER", listing: headphones, newPrice: 1, days: 7 });
  assert.match(none.body, /تأخر عليّ فهم طلبك/u);
  assert.deepEqual([reads.length, calls], [2, 0]);
  assert.ok(Date.now() - started < 6_500, "one limit, not one after another");
  silentReads = 0;
});

test("QO-01 with DINAR_QUICK_OFFER Jassim suggests the length, tells of another price, and the review is edited in place", async () => {
  process.env.DINAR_QUICK_OFFER = "true";
  const conv = await sellerConversation();
  const next = (message: string) => { reads.length = 0; return withMode("HYBRID", async () => say(seller.cookie, conv, message)); };
  const ready = await read("الدشداشة بدي عليها عرض بدل 9 صار 6", { command: "OFFER", listing: dishdasha, newPrice: 6 }, conv);
  assert.match(ready.payload.managementPreview?.afterValue ?? "", /6\.000 بدل 10\.000 \(خصم 40%\)/u, ready.body);
  assert.equal(ready.payload.managementPreview.offer.durationMs, 7 * 86_400_000);
  assert.match(ready.payload.managementPreview.offer.note, /ذكرت السعر القديم 9، وسعر إعلانك الآن 10\.000 JOD.*مدة 7 أيام/u);
  const shorter = await next("المدة 3 أيام");
  assert.equal(shorter.payload.managementPreview?.offer.durationMs, 3 * 86_400_000, shorter.body);
  assert.match(shorter.payload.managementPreview.afterValue, /6\.000 بدل/u, "the price is kept");
  const price = await next("خليها 7");
  assert.match(price.payload.managementPreview?.afterValue ?? "", /7\.000 بدل/u, price.body);
  assert.equal(price.payload.managementPreview.offer.durationMs, 3 * 86_400_000);
  const tooLong = await next("المدة 40 يوم");
  assert.match(tooLong.body, /بين ساعة و30 يومًا/u);
  assert.equal(reads.length + calls, 0, "no model for any edit");
  const apply = (id: string, who = seller.cookie) => request(`/ai/listing-management-previews/${id}/action`, "POST", { action: "CONFIRM" }, who);
  assert.equal(await offerOf(ids.dishdasha!), null, "nothing changed yet");
  const old = await apply(ready.payload.managementPreview.previewId);
  assert.equal(old.data?.status, "CANCELLED", old.text);
  assert.equal(await offerOf(ids.dishdasha!), null);
  assert.equal((await apply(price.payload.managementPreview.previewId, (await fresh()).cookie)).status, 404);
  const done = await apply(price.payload.managementPreview.previewId);
  assert.equal(done.data?.status, "CONFIRMED", done.text);
  assert.equal((await offerOf(ids.dishdasha!) as { priceMinor?: number } | null)?.priceMinor, 7_000);
});

test("QO-02 what was said is kept until the price is given; a number elsewhere is not an offer", async () => {
  const conv = await sellerConversation();
  const vague = await read("بدي اعمل عرض حلو على السماعة لمدة يومين", { command: "OFFER", listing: headphones, percent: 30, days: 2 }, conv);
  assert.match(vague.body, /كم السعر الجديد/u);
  reads.length = 0;
  const priced = await withMode("HYBRID", async () => say(seller.cookie, conv, "دينار ونص"));
  assert.equal(priced.payload.managementPreview, undefined, "a price it cannot read exactly is never rounded");
  const again = await read("السماعة خليها عليها خصم 50% لمدة يومين", { command: "OFFER", listing: headphones, percent: 50, days: 2 }, await sellerConversation());
  assert.match(again.payload.managementPreview?.afterValue ?? "", /1\.000 بدل 2\.000/u, again.body);
  assert.equal(again.payload.managementPreview.offer.durationMs, 2 * 86_400_000);
  assert.equal(again.payload.managementPreview.offer.note, undefined);
  const kept = await sellerConversation();
  await read("السماعة بدي عليها تخفيض حلو لمدة يومين", { command: "OFFER", listing: headphones }, kept);
  reads.length = 0;
  const half = await withMode("HYBRID", async () => say(seller.cookie, kept, "خصم 50%"));
  assert.match(half.payload.managementPreview?.afterValue ?? "", /1\.000 بدل 2\.000/u, half.body);
  assert.equal(half.payload.managementPreview.offer.durationMs, 2 * 86_400_000);
  assert.equal(reads.length, 0);
  const forgot = await read("الدشداشة بدي عليها عرض بدل 10 خليها بخمسة لمدة أسبوعين", { command: "OFFER", listing: dishdasha }, await sellerConversation());
  assert.match(forgot.payload.managementPreview?.afterValue ?? "", /5\.000 بدل 10\.000/u, forgot.body);
  assert.equal(forgot.payload.managementPreview.offer.durationMs, 14 * 86_400_000);
  // The model names the offer but not the listing, and «كام يوم» is no length: both are read here.
  const unnamedConv = await sellerConversation();
  const unnamed = await read("الدشداشة بدي عليها عرض بدل 10 خليها بستة كام يوم", { command: "OFFER" }, unnamedConv);
  assert.match(unnamed.payload.managementPreview?.afterValue ?? "", /6\.000 بدل 10\.000/u, unnamed.body);
  assert.equal(unnamed.payload.managementPreview.offer.durationMs, 7 * 86_400_000);
  const cancelled = await withMode("HYBRID", async () => say(seller.cookie, unnamedConv, "ألغِ"));
  assert.match(cancelled.body, /أُلغيت المعاينة/u);
  const alone = await withMode("HYBRID", async () => say(seller.cookie, await sellerConversation(), "سبع أيام"));
  assert.equal(alone.payload.managementPreview, undefined, alone.body);
  delete process.env.DINAR_QUICK_OFFER;
});

test("QO-03 which short answers are read", () => {
  const DAY = 86_400_000;
  assert.deepEqual(offerAnswer("سبع أيام"), { durationMs: 7 * DAY });
  assert.deepEqual(offerAnswer("لمدة أسبوعين"), { durationMs: 14 * DAY });
  assert.deepEqual(offerAnswer("خليها ٢٥ دينار"), { price: "25" });
  assert.deepEqual(offerAnswer("خمسة وعشرين"), { price: "25" });
  assert.deepEqual(offerAnswer("20% أسبوع"), { percent: 20, durationMs: 7 * DAY });
  for (const other of ["نعم", "بدي كرسي 20", "الأول", "10 20", "شو رأيك"]) assert.equal(offerAnswer(other), undefined, other);
  for (const [words, amount] of [
    ["عرض بـ20 لمدة 7 أيام", { price: "20" }], ["بدل خمسة وعشرين صار عشرين لمدة أسبوع", { price: "20" }], ["خليه بدل عشرة ستة سبع أيام", { price: "6" }],
    ["بدل دينارين صار بدينار", { price: "1" }], ["ايفون 13 خليه بخمسة وعشرين", { price: "25" }], ["ايفون 13 خصم 20% أسبوعين", { percent: 20 }],
    ["نزل سعر ايفون 13 شوي", {}], ["بين 10 و 20", {}], ["بعشرة أو بعشرين", {}],
  ] as const) assert.deepEqual(newAmountSaid(words), amount, words);
  assert.deepEqual(durationsSaid(["نزله كام يوم"]), []);
  assert.deepEqual(durationsSaid(["عرض ليوم"]), [DAY]);
  const shop = [{ title: "كرسي مكتب أسود مستعمل" }, { title: "طاولة خشب" }, { title: "لابتوب ديل مستعمل" }];
  assert.equal(listingSaid("الكرسي بدي عليه عرض", shop), shop[0]);
  assert.equal(listingSaid("بدي عرض على المستعمل", shop), undefined, "two could be meant");
  assert.equal(listingSaid("بدي عرض", shop), undefined);
  assert.equal(oldPriceSaid("بدل خمسة وعشرين صار عشرين"), 25);
  assert.equal(oldPriceSaid("خليه 6 بدل عشرة"), 10);
});

after(async () => {
  server.close();
  await pool.end();
});
