/**
 * Jassim Bird pricing (owner's clarification, 2026-12-16). Pure and offline.
 *
 *  BP-01 every worked example from the owner's pricing note.
 *  BP-02 a part of an hour counts as a whole hour (3 days + 1.5 hours = 7 JOD, shown before approval).
 *  BP-03 integer money only, the lines add up to the total, nothing is counted twice.
 *  BP-04 the run window is enforced (1 hour to 30 days) and bad input is refused.
 *  BP-05 a cheaper full-day option is a hint only; the quoted total is what was asked for.
 *  BP-06 the policy is central: a changed policy changes every amount, and the version travels.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { BIRD_PRICING_POLICY, BirdPricingError, durationLabel, formatJod, quoteBirdPrice } from "../src/lib/ads/bird-pricing.ts";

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
