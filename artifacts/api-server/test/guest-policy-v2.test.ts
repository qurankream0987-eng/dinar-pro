/**
 * Guest policy v2 (owner decisions 2026-12-20): a server-issued guest id, a daily guest allowance
 * of 10 replies and at most 15k tokens, failures never counted, a per-address daily ceiling.
 * Real usage ledger on a disposable loopback database; no model is called.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool } from "@workspace/db";
import app from "../src/app";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import { BASIC_MODE_NOTE, GUEST_DAY_EXHAUSTED_MESSAGE } from "../src/routes/ai";
import { searchMarketplaceListings } from "../src/lib/marketplace-listings";
import { aiUsageSummary, guestIdUsageKey, reserveAiUsage, settleAiUsage, type AiUsageOwner } from "../src/lib/ai-usage";
import { clearGuestId, GUEST_ID_COOKIE, countGuestAddressReply, guestAddressDayLimited, guestIdFor, secondsToUtcMidnight } from "../src/lib/guest-policy";
import { marketFor } from "../src/lib/markets";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.DINAR_GUEST_POLICY_V2 = "true";
const market = await marketFor({ actor: { activeMarketId: "JO" } } as never);

function fakeExchange(cookie?: string) {
  const set: { name: string; value: string; options: Record<string, unknown> }[] = [];
  const cleared: string[] = [];
  const req = { cookies: cookie ? { [GUEST_ID_COOKIE]: cookie } : {} } as never;
  const res = { cookie: (name: string, value: string, options: Record<string, unknown>) => set.push({ name, value, options }), clearCookie: (name: string) => cleared.push(name) } as never;
  return { req, res, set, cleared };
}

const reply = async (owner: AiUsageOwner, now: Date, outcome: "SUCCESS" | "PROVIDER_FAILED" = "SUCCESS", tokens = 200) => {
  const reserved = await reserveAiUsage({ owner, resource: "TEXT_REQUEST", idempotencyKey: `gp2:${randomUUID()}`, now });
  if (!reserved.ok) return reserved;
  await settleAiUsage(reserved.reservation.id, { outcome, providerCalls: 1, inputTokens: tokens / 2, outputTokens: tokens / 2 }, now);
  return reserved;
};

await test("GP2-1 the guest id is server-issued, signed and HttpOnly; a forged one is replaced; sign-in clears it", () => {
  const first = fakeExchange();
  const id = guestIdFor(first.req, first.res);
  assert.match(id, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(first.set.length, 1);
  assert.equal(first.set[0]!.options.httpOnly, true);
  assert.equal(first.set[0]!.options.sameSite, "lax");

  const again = fakeExchange(first.set[0]!.value);
  assert.equal(guestIdFor(again.req, again.res), id, "a valid cookie keeps the same guest");
  assert.equal(again.set.length, 0);

  const forged = fakeExchange(`${id}.forgedsignatureforgedsignature12`);
  assert.notEqual(guestIdFor(forged.req, forged.res), id, "a forged signature is not trusted");

  const signIn = fakeExchange(first.set[0]!.value);
  clearGuestId(signIn.res);
  assert.deepEqual(signIn.cleared, [GUEST_ID_COOKIE]);
});

await test("GP2-2 ten guest replies a day; failures are not counted; the allowance renews at UTC midnight", async () => {
  const owner: AiUsageOwner = { kind: "GUEST", guestKey: guestIdUsageKey(randomUUID().replace(/-/g, "").slice(0, 22)), market };
  const day = new Date("2026-12-20T10:00:00Z");
  for (let index = 0; index < 9; index += 1) assert.ok((await reply(owner, day)).ok);
  assert.ok((await reply(owner, day, "PROVIDER_FAILED")).ok, "a failed reply is attempted");
  const summary = await aiUsageSummary(owner, day);
  assert.equal(summary.period.kind, "CALENDAR_DAY");
  assert.equal(summary.resources.find((item) => item.resource === "TEXT_REQUEST")!.used, 9, "the failure was not counted");
  assert.ok((await reply(owner, day)).ok, "the tenth reply");
  const refused = await reply(owner, day);
  assert.ok(!refused.ok && refused.reason === "USER_ALLOWANCE_EXHAUSTED");
  assert.equal(refused.renewsAt.toISOString(), "2026-12-21T00:00:00.000Z");
  assert.ok((await reply(owner, new Date("2026-12-21T00:00:01Z"))).ok, "a new day starts again");
});

await test("GP2-3 at most 15k guest tokens a day, whatever the policy allows", async () => {
  const owner: AiUsageOwner = { kind: "GUEST", guestKey: guestIdUsageKey(randomUUID().replace(/-/g, "").slice(0, 22)), market };
  const day = new Date("2026-12-22T10:00:00Z");
  assert.equal((await aiUsageSummary(owner, day)).tokens.limit, 15_000);
  assert.ok((await reply(owner, day, "SUCCESS", 12_000)).ok);
  const refused = await reply(owner, day);
  assert.ok(!refused.ok && refused.reason === "TOKEN_ALLOWANCE_EXHAUSTED", "the next estimate does not fit the day");
});

await test("GP2-4 the address ceiling (default 50) is read-only; only counted successes reach it", async () => {
  // The default ceiling (50) is above the 21 attempts one counter row may hold: it is sharded.
  const env = { DINAR_GUEST_POLICY_V2: "true" };
  const ip = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
  for (let index = 0; index < 25; index += 1) assert.equal(await guestAddressDayLimited(ip, env), false, "checking never counts");
  for (let index = 0; index < 49; index += 1) await countGuestAddressReply(ip, env);
  assert.equal(await guestAddressDayLimited(ip, env), false, "49 successes: still open");
  await countGuestAddressReply(ip, env);
  assert.equal(await guestAddressDayLimited(ip, env), true, "50 successes: the address is at its ceiling");
  assert.equal(await guestAddressDayLimited(ip, { DINAR_GUEST_POLICY_V2: "false" }), false, "off without the flag");
  assert.ok(secondsToUtcMidnight(new Date("2026-12-20T23:59:30Z")) === 30);
});

await test("GP2-5 without the flag the guest keeps the policy period", async () => {
  process.env.DINAR_GUEST_POLICY_V2 = "false";
  try {
    const owner: AiUsageOwner = { kind: "GUEST", guestKey: guestIdUsageKey("flagofftestguestid0001"), market };
    const summary = await aiUsageSummary(owner, new Date("2026-12-20T10:00:00Z"));
    assert.equal(summary.period.kind, "CALENDAR_MONTH");
    assert.notEqual(summary.tokens.limit, 15_000);
  } finally {
    process.env.DINAR_GUEST_POLICY_V2 = "true";
  }
});

// Route level: the real /api/ai/preview guest turn with a scripted gateway (no provider call).
let failing = false;
const modelCalls: string[] = [];
const gateway: ConversationModelGateway = {
  providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fixture/guest-policy-v2" },
  async proposeToolCall() {
    modelCalls.push("call");
    if (failing) {
      throw Object.assign(new Error("scripted provider failure"), { status: 503 });
    }
    return {
      id: "c", name: "dinarConversationTurn",
      arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "جواب تجريبي" }),
      provider: "OPENAI_COMPATIBLE", requestedModel: "fixture/guest-policy-v2", actualModel: "fixture/guest-policy-v2",
      usage: { inputTokens: 40, outputTokens: 10 },
    };
  },
};
app.locals.conversationModelGateway = gateway;
process.env.DINAR_GUEST_IP_DAILY_LIMIT = "12";
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;

async function guestTurn(ip: string, cookie: string, message = "ما عاصمة اليابان؟") {
  const response = await fetch(`${base}/ai/preview`, {
    method: "POST",
    headers: { "content-type": "application/json", "X-Forwarded-For": ip, cookie: ["bdinar_guest_market=JO", cookie].filter(Boolean).join("; ") },
    body: JSON.stringify({ message, marketId: "JO" }),
  });
  const raw = await response.text();
  const issued = response.headers.getSetCookie().map((line) => line.split(";")[0]!).find((pair) => pair.startsWith(`${GUEST_ID_COOKIE}=`));
  return { status: response.status, raw, cookie: issued ?? cookie };
}
const guestIdOf = (cookie: string) => decodeURIComponent(cookie.split("=")[1]!).split(".")[0]!;
const usedToday = async (cookie: string) =>
  (await aiUsageSummary({ kind: "GUEST", guestKey: guestIdUsageKey(guestIdOf(cookie)), market })).resources.find((item) => item.resource === "TEXT_REQUEST")!.used;
const freshIp = () => `203.0.113.${Math.floor(Math.random() * 250) + 1}`;
const exhausted = (raw: string) => raw.includes(GUEST_DAY_EXHAUSTED_MESSAGE.slice(0, 30));

await test("GP2-6 a guest whose own allowance is spent cannot use up the address share of others", async () => {
  const ip = freshIp();
  let first = await guestTurn(ip, "");
  assert.equal(first.status, 200, first.raw);
  const cookie = first.cookie;
  assert.ok(cookie.startsWith(`${GUEST_ID_COOKIE}=`), "the server issued a guest id");
  for (let index = 1; index < 10; index += 1) first = await guestTurn(ip, cookie);
  assert.equal(await usedToday(cookie), 10);
  const calls = modelCalls.length;
  // Five refusals keep this address under the separate 15-minute flood limit (20 previews).
  for (let index = 0; index < 5; index += 1) {
    const refused = await guestTurn(ip, cookie);
    assert.ok(exhausted(refused.raw), refused.raw.slice(0, 200));
  }
  assert.equal(modelCalls.length, calls, "refused requests reach no model");
  assert.equal(await usedToday(cookie), 10, "refusals are not counted");
  const neighbour = await guestTurn(ip, "");
  assert.ok(!exhausted(neighbour.raw), "another visitor on the same network still gets a reply (address count 10 of 12)");
  assert.equal(await usedToday(neighbour.cookie), 1);
});

await test("GP2-7 provider failures count neither for the guest nor for the address; the address ceiling refuses and releases", async () => {
  const ip = freshIp();
  failing = true;
  let one: Awaited<ReturnType<typeof guestTurn>>;
  try {
    one = await guestTurn(ip, "");
    one = await guestTurn(ip, one.cookie);
    one = await guestTurn(ip, one.cookie);
  } finally {
    failing = false;
  }
  const cookie = one.cookie;
  assert.equal(one.status, 200, one.raw);
  assert.ok(!exhausted(one.raw), "a failure is reported as a failure, not as a spent allowance");
  assert.equal(await usedToday(cookie), 0, "failures are not counted for the guest");
  for (let index = 0; index < 9; index += 1) assert.ok(!exhausted((await guestTurn(ip, cookie)).raw));
  assert.equal(await usedToday(cookie), 9);
  let other = await guestTurn(ip, "");
  other = await guestTurn(ip, other.cookie);
  other = await guestTurn(ip, other.cookie);
  assert.equal(await usedToday(other.cookie), 3, "9 + 3 = 12 successes: failures did not count for the address");
  const calls = modelCalls.length;
  const refused = await guestTurn(ip, other.cookie);
  assert.ok(exhausted(refused.raw), "the address reached its ceiling of 12");
  assert.equal(modelCalls.length, calls, "no model call past the ceiling");
  assert.equal(await usedToday(other.cookie), 3, "the ceiling refusal released the guest's reservation");
  const elsewhere = await guestTurn(freshIp(), other.cookie);
  assert.ok(!exhausted(elsewhere.raw), "the ceiling belongs to the address, not the visitor");
});

await test("GP2-8 a guest market search is not counted", async () => {
  const ip = freshIp();
  const start = await guestTurn(ip, "", "أبحث عن آيفون");
  assert.equal(start.status, 200, start.raw);
  const second = await guestTurn(ip, start.cookie, "ابحث عن سماعات");
  assert.equal(second.status, 200, second.raw);
  assert.equal(await usedToday(start.cookie), 0, "searching the market does not use the allowance");
});

await test("GP2-9 basic mode: a visitor whose replies are spent still gets the market searched with their words", async () => {
  // A word that alone finds listings in this market, from the fixtures themselves.
  const shown = await searchMarketplaceListings(market, { conversational: true, sponsoredPlacement: false, limit: 50, search: "" });
  let word: string | undefined;
  for (const candidate of shown.flatMap((item) => String(item.title).split(/\s+/u)))
    if ([...candidate].length >= 4 && /^[\u0621-\u064A]+$/u.test(candidate) && !["اختبار", "تطوير"].includes(candidate) &&
      (await searchMarketplaceListings(market, { conversational: true, sponsoredPlacement: false, limit: 1, search: candidate })).length) { word = candidate; break; }
  assert.ok(word, "the fixtures publish a listing with a searchable word");
  const sentence = `${word} مناسب لأخي الصغير في البيت، شو بتنصحني؟`;
  const ip = freshIp();
  let turn = await guestTurn(ip, "");
  const cookie = turn.cookie;
  for (let index = 1; index < 10; index += 1) turn = await guestTurn(ip, cookie);
  assert.equal(await usedToday(cookie), 10);
  const before = process.env.DINAR_SEARCH_BASIC_MODE;
  try {
    delete process.env.DINAR_SEARCH_BASIC_MODE;
    const off = await guestTurn(ip, cookie, sentence);
    assert.ok(exhausted(off.raw), "off: the refusal as before");
    process.env.DINAR_SEARCH_BASIC_MODE = "true";
    const calls = modelCalls.length;
    const on = await guestTurn(ip, cookie, sentence);
    assert.equal(on.status, 200, on.raw);
    assert.ok(on.raw.includes(BASIC_MODE_NOTE.slice(0, 20)), on.raw.slice(0, 300));
    assert.ok(on.raw.includes("LISTING_RESULTS"), "the market's own results");
    assert.ok(!exhausted(on.raw));
    assert.equal(modelCalls.length, calls, "no model is asked");
    assert.equal(await usedToday(cookie), 10, "nothing is counted");
    const nothing = await guestTurn(ip, cookie, "ما عاصمة اليابان؟");
    assert.ok(exhausted(nothing.raw), "words that name nothing on sale keep the refusal");
  } finally {
    if (before === undefined) delete process.env.DINAR_SEARCH_BASIC_MODE;
    else process.env.DINAR_SEARCH_BASIC_MODE = before;
  }
});

server.close();
await pool.end();
