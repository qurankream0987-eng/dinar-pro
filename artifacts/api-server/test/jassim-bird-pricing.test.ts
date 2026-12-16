/**
 * Jassim Bird pricing (owner's clarification, 2026-12-16). Pure and offline.
 *
 *  BP-01 every worked example from the owner's pricing note.
 *  BP-02 a part of an hour counts as a whole hour (3 days + 1.5 hours = 7 JOD, shown before approval).
 *  BP-03 integer money only, the lines add up to the total, nothing is counted twice.
 *  BP-04 the run window is enforced (1 hour to 30 days) and bad input is refused.
 *  BP-05 a cheaper full-day option is a hint only; the quoted total is what was asked for.
 *  BP-06 the policy is central: a changed policy changes every amount, and the version travels.
 *  BP-07 another wallet currency: the JOD total converts once, rounded half up at that currency's
 *        own precision (3 decimals for KWD, 2 for SAR, ISO 3 for IQD); JOD is never converted.
 *  BP-08 a currency with no rate in the policy is refused (NO_RATE), never guessed; bad rates are refused.
 *  BP-09 the price lock holds for 30 minutes and only for the same currency, duration and JOD total.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { BIRD_PRICING_POLICY, BirdPricingError, durationLabel, formatJod, quoteBirdPrice } from "../src/lib/ads/bird-pricing.ts";
import { BIRD_FX_LOCK_MS, birdChargeFor, birdFxRateFor, convertJodMinor, formatMoneyLabel, freshLock, rateLabel, rateMicros } from "../src/lib/ads/bird-fx.ts";

const H = 60;
const D = 24 * H;
const jod = (minutes: number) => quoteBirdPrice(minutes).totalMinor / 1000;

test("BP-01 the owner's worked examples", () => {
  assert.equal(jod(72 * H), 5, "up to 72 hours is 5 JOD");
  assert.equal(jod(1 * H), 5, "a short run still costs the base");
  assert.equal(jod(3 * D + 1 * H), 6);
  assert.equal(jod(3 * D + 5 * H), 10);
  assert.equal(jod(4 * D), 6);
  assert.equal(jod(5 * D), 7);
  assert.equal(jod(7 * D), 9);
  assert.equal(jod(10 * D), 12);
  assert.equal(jod(14 * D), 16);
});

test("BP-02 a part of an hour is billed as a whole hour", () => {
  const quote = quoteBirdPrice(3 * D + 90);
  assert.equal(quote.totalMinor, 7_000);
  assert.equal(quote.extraHours, 2);
  assert.equal(quote.roundedUp, true);
  assert.match(quote.lines.at(-1)!.label, /جزء الساعة يُحسب ساعة كاملة/);
  assert.equal(quoteBirdPrice(3 * D + 1).totalMinor, 6_000, "one extra minute is one extra hour");
});

test("BP-03 integer amounts, lines sum to the total, no double counting", () => {
  for (let minutes = 60; minutes <= 30 * D; minutes += 37) {
    const quote = quoteBirdPrice(minutes);
    assert.ok(Number.isSafeInteger(quote.totalMinor));
    assert.equal(quote.lines.reduce((sum, line) => sum + line.amountMinor, 0), quote.totalMinor);
    for (const line of quote.lines) assert.equal(line.amountMinor, line.quantity * line.unitMinor);
    assert.ok(quote.extraHours < 24, "remaining hours are always fewer than a day");
    assert.equal(quote.currencyCode, "JOD");
  }
  assert.deepEqual(
    quoteBirdPrice(4 * D + 2 * H).lines.map((line) => [line.key, line.quantity, line.amountMinor]),
    [["BASE", 1, 5_000], ["EXTRA_DAYS", 1, 1_000], ["EXTRA_HOURS", 2, 2_000]],
  );
});

test("BP-04 the run window is enforced", () => {
  assert.throws(() => quoteBirdPrice(59), (e: unknown) => e instanceof BirdPricingError && e.code === "DURATION_TOO_SHORT");
  assert.throws(() => quoteBirdPrice(30 * D + 1), (e: unknown) => e instanceof BirdPricingError && e.code === "DURATION_TOO_LONG");
  for (const bad of [0, -60, 1.5, Number.NaN, Number.POSITIVE_INFINITY])
    assert.throws(() => quoteBirdPrice(bad), (e: unknown) => e instanceof BirdPricingError);
  assert.equal(jod(30 * D), 32);
  assert.equal(jod(3 * D + 23 * H + 30), 6, "23.5 extra hours round up to one extra day, not 24 hours");
});

test("BP-05 a cheaper full-day option is offered as a hint, never charged instead", () => {
  const quote = quoteBirdPrice(4 * D + 23 * H);
  assert.equal(quote.totalMinor, 29_000, "the asked-for run is priced exactly as the rule says");
  assert.deepEqual(quote.cheaperFullDays, { days: 5, totalMinor: 7_000 });
  assert.equal(quoteBirdPrice(3 * D + 1 * H).cheaperFullDays, undefined, "6 JOD is already cheaper than 4 days");
  assert.equal(quoteBirdPrice(5 * D).cheaperFullDays, undefined);
});

test("BP-06 the central policy drives every amount", () => {
  const policy = { ...BIRD_PRICING_POLICY, version: 2, baseMinor: 6_000, extraDayMinor: 2_000 };
  const quote = quoteBirdPrice(5 * D, policy);
  assert.equal(quote.totalMinor, 10_000);
  assert.equal(quote.policyVersion, 2);
  assert.ok(Object.isFrozen(BIRD_PRICING_POLICY));
  assert.equal(formatJod(7_000), "7.000 د.أ");
  assert.equal(durationLabel(3 * D + 90), "3 أيام وساعة و30 دقيقة");
  assert.equal(durationLabel(72 * H), "3 أيام");
});

test("BP-07 a JOD total converts once into the wallet currency at its own precision", () => {
  assert.equal(convertJodMinor(7000, "0.4337", "KWD"), 3036, "3.0359 KWD rounds half up to 3.036");
  assert.equal(convertJodMinor(5000, "0.4337", "KWD"), 2169, "2.1685 KWD rounds half up to 2.169");
  assert.equal(convertJodMinor(7000, "5.289139", "SAR"), 3702, "37.023973 SAR rounds to 37.02");
  assert.equal(convertJodMinor(5000, "1849.5", "IQD"), 9247500, "IQD keeps its ISO 3-decimal precision");
  assert.throws(() => convertJodMinor(1, "0.5", "SAR"), /out of range/, "an amount that would round to zero is refused, never charged as zero");
  assert.equal(formatMoneyLabel(3036, "KWD"), "3.036 د.ك");
  assert.equal(formatMoneyLabel(3702, "SAR"), "37.02 ر.س");
  assert.equal(rateLabel("0.4337", "KWD"), "1 د.أ = 0.4337 د.ك");
  const quote = quoteBirdPrice(3 * D + 90);
  const same = birdChargeFor(quote, "JOD", null);
  assert.deepEqual(same, { kind: "SAME", currencyCode: "JOD", chargeMinor: 7000, jodMinor: 7000 });
  const kwd = birdChargeFor(quote, "KWD", { currencyCode: "KWD", perJod: "0.4337", policyVersion: 3 });
  assert.equal(kwd.kind, "CONVERTED");
  assert.equal(kwd.kind === "CONVERTED" && kwd.chargeMinor, 3036);
  assert.equal(kwd.kind === "CONVERTED" && kwd.policyVersion, 3, "the rate's policy version travels with the charge");
  for (const minutes of [1 * H, 3 * D + 1 * H, 10 * D, 30 * D]) {
    const total = quoteBirdPrice(minutes).totalMinor;
    const charged = convertJodMinor(total, "0.4337", "KWD");
    assert.ok(Number.isInteger(charged) && charged > 0);
    assert.ok(Math.abs(charged - (total * 0.4337 * 1000) / 1000) <= 0.5, `${minutes}: off by more than half a fils`);
  }
});

test("BP-08 no rate means no charge; bad rates are refused", () => {
  const policy = { version: 4, birdExchangeRates: [{ currencyCode: "KWD", perJod: "0.4337" }] };
  assert.deepEqual(birdFxRateFor(policy, "KWD"), { currencyCode: "KWD", perJod: "0.4337", policyVersion: 4 });
  assert.equal(birdFxRateFor(policy, "EGP"), null);
  const refused = birdChargeFor(quoteBirdPrice(2 * D), "EGP", birdFxRateFor(policy, "EGP"));
  assert.deepEqual(refused, { kind: "NO_RATE", currencyCode: "EGP", jodMinor: 5000 });
  for (const bad of ["0", "-1", "1e3", "abc", "1.1234567", ""]) assert.throws(() => rateMicros(bad), `${bad} is refused`);
});

test("BP-09 the shown amount is locked for 30 minutes, for that exact price only", () => {
  const now = new Date("2026-12-16T09:00:00Z");
  const lock = { lock: true as const, currencyCode: "KWD", durationMinutes: 4410, jodMinor: 7000, chargeMinor: 3036, perJod: "0.4337", policyVersion: 3, lockedAt: now.toISOString() };
  const same = { currencyCode: "KWD", durationMinutes: 4410, jodMinor: 7000 };
  assert.equal(freshLock(lock, { ...same, now: new Date(now.getTime() + BIRD_FX_LOCK_MS - 1) }), lock);
  assert.equal(freshLock(lock, { ...same, now: new Date(now.getTime() + BIRD_FX_LOCK_MS + 1) }), null, "older than 30 minutes");
  assert.equal(freshLock(lock, { ...same, durationMinutes: 4500, now }), null, "a changed duration needs a new amount");
  assert.equal(freshLock(lock, { ...same, jodMinor: 8000, now }), null);
  assert.equal(freshLock(lock, { ...same, currencyCode: "SAR", now }), null);
  assert.equal(freshLock({ ...quoteBirdPrice(60) }, { ...same, now }), null, "a quote is not a lock");
});
