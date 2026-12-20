/**
 * Guest policy v2 (owner decisions 2026-12-20): a server-issued guest id, a daily guest allowance
 * of 10 replies and at most 15k tokens, failures never counted, a per-address daily ceiling.
 * Real usage ledger on a disposable loopback database; no model is called.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pool } from "@workspace/db";
import { aiUsageSummary, guestIdUsageKey, reserveAiUsage, settleAiUsage, type AiUsageOwner } from "../src/lib/ai-usage";
import { clearGuestId, GUEST_ID_COOKIE, guestAddressDayLimited, guestIdFor, secondsToUtcMidnight } from "../src/lib/guest-policy";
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

await test("GP2-4 one address has a daily ceiling of guest replies (shared networks allowed)", async () => {
  const env = { DINAR_GUEST_POLICY_V2: "true", DINAR_GUEST_IP_DAILY_LIMIT: "10" };
  const ip = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
  for (let index = 0; index < 10; index += 1) assert.equal(await guestAddressDayLimited(ip, env), false);
  assert.equal(await guestAddressDayLimited(ip, env), true, "the eleventh reply from one address is refused");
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

await pool.end();
