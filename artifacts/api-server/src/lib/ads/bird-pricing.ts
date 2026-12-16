/**
 * Jassim Bird pricing (owner's clarification, 2026-12-16). One central policy, integer money only,
 * always recomputed on the server; the card shows exactly the lines this module returns.
 *
 *   - 5 JOD covers a run of up to 72 hours;
 *   - every full extra day costs 1 JOD;
 *   - every extra hour beyond the full days costs 1 JOD, and a part of an hour counts as a whole hour
 *     (owner: 3 days + 1.5 hours is 2 extra hours, so 7 JOD);
 *   - rounded hours that reach 24 are one more day, not 24 hours;
 *   - the price is in JOD in every market.
 *
 * Nothing is counted twice: the base covers the first 72 hours, full days are counted before the
 * remaining hours, and the remaining hours are always fewer than 24.
 */
export const BIRD_PRICING_POLICY = Object.freeze({
  version: 1,
  currencyCode: "JOD",
  /** JOD has three minor digits (fils): 1 JOD = 1000. */
  minorUnitScale: 3,
  baseMinor: 5_000,
  baseCoversMinutes: 72 * 60,
  extraDayMinor: 1_000,
  extraHourMinor: 1_000,
  /** Shortest and longest run the merchant may buy. */
  minMinutes: 60,
  maxMinutes: 30 * 24 * 60,
});

export type BirdPricingPolicy = typeof BIRD_PRICING_POLICY;

export type BirdPriceLine = { key: "BASE" | "EXTRA_DAYS" | "EXTRA_HOURS"; label: string; quantity: number; unitMinor: number; amountMinor: number };

export type BirdPriceQuote = {
  policyVersion: number;
  currencyCode: string;
  durationMinutes: number;
  extraDays: number;
  extraHours: number;
  /** True when a part of an hour was rounded up to a whole hour. */
  roundedUp: boolean;
  lines: BirdPriceLine[];
  totalMinor: number;
  /** When the same run rounded up to full days costs less, the cheaper option (shown as a hint only). */
  cheaperFullDays?: { days: number; totalMinor: number };
};

export class BirdPricingError extends Error {
  code: "DURATION_TOO_SHORT" | "DURATION_TOO_LONG" | "DURATION_INVALID";
  constructor(code: "DURATION_TOO_SHORT" | "DURATION_TOO_LONG" | "DURATION_INVALID", message: string) {
    super(message);
    this.code = code;
  }
}

const HOUR = 60;
const DAY = 24 * HOUR;

export function formatJod(minor: number, policy: BirdPricingPolicy = BIRD_PRICING_POLICY): string {
  const scale = 10 ** policy.minorUnitScale;
  return `${(minor / scale).toFixed(policy.minorUnitScale)} د.أ`;
}

function priceOnly(durationMinutes: number, policy: BirdPricingPolicy) {
  const extra = Math.max(0, durationMinutes - policy.baseCoversMinutes);
  let extraDays = Math.floor(extra / DAY);
  const remainder = extra - extraDays * DAY;
  let extraHours = Math.ceil(remainder / HOUR);
  // Rounding a part-hour up can reach a whole day (e.g. 23.5 extra hours): that is one more day,
  // never 24 separate hours.
  if (extraHours === 24) {
    extraDays += 1;
    extraHours = 0;
  }
  return {
    extraDays,
    extraHours,
    roundedUp: remainder % HOUR !== 0,
    totalMinor: policy.baseMinor + extraDays * policy.extraDayMinor + extraHours * policy.extraHourMinor,
  };
}

/** The itemized price of one Bird run. Throws `BirdPricingError` outside the allowed window. */
export function quoteBirdPrice(durationMinutes: number, policy: BirdPricingPolicy = BIRD_PRICING_POLICY): BirdPriceQuote {
  if (!Number.isSafeInteger(durationMinutes) || durationMinutes <= 0)
    throw new BirdPricingError("DURATION_INVALID", "مدة الحملة غير صالحة.");
  if (durationMinutes < policy.minMinutes)
    throw new BirdPricingError("DURATION_TOO_SHORT", `أقصر مدة لحملة جاسم الطائر ${policy.minMinutes / HOUR} ساعة.`);
  if (durationMinutes > policy.maxMinutes)
    throw new BirdPricingError("DURATION_TOO_LONG", `أطول مدة لحملة جاسم الطائر ${policy.maxMinutes / DAY} يومًا.`);
  const { extraDays, extraHours, roundedUp, totalMinor } = priceOnly(durationMinutes, policy);
  const lines: BirdPriceLine[] = [
    { key: "BASE", label: "السعر الأساسي (حتى 72 ساعة)", quantity: 1, unitMinor: policy.baseMinor, amountMinor: policy.baseMinor },
  ];
  if (extraDays) lines.push({ key: "EXTRA_DAYS", label: "أيام إضافية", quantity: extraDays, unitMinor: policy.extraDayMinor, amountMinor: extraDays * policy.extraDayMinor });
  if (extraHours)
    lines.push({
      key: "EXTRA_HOURS",
      label: roundedUp ? "ساعات إضافية (جزء الساعة يُحسب ساعة كاملة)" : "ساعات إضافية",
      quantity: extraHours,
      unitMinor: policy.extraHourMinor,
      amountMinor: extraHours * policy.extraHourMinor,
    });
  const quote: BirdPriceQuote = {
    policyVersion: policy.version,
    currencyCode: policy.currencyCode,
    durationMinutes,
    extraDays,
    extraHours,
    roundedUp,
    lines,
    totalMinor,
  };
  // A hint only: the price above is what the merchant asked for and what is charged.
  if (extraHours) {
    const days = Math.ceil(durationMinutes / DAY);
    if (days * DAY <= policy.maxMinutes) {
      const rounded = priceOnly(days * DAY, policy).totalMinor;
      if (rounded < totalMinor) quote.cheaperFullDays = { days, totalMinor: rounded };
    }
  }
  return quote;
}

/** «3 أيام و5 ساعات» from minutes, for the card and the conversation. */
export function durationLabel(minutes: number): string {
  const days = Math.floor(minutes / DAY);
  const hours = Math.floor((minutes - days * DAY) / HOUR);
  const mins = minutes - days * DAY - hours * HOUR;
  const parts: string[] = [];
  if (days) parts.push(days === 1 ? "يوم" : days === 2 ? "يومان" : days <= 10 ? `${days} أيام` : `${days} يومًا`);
  if (hours) parts.push(hours === 1 ? "ساعة" : hours === 2 ? "ساعتان" : hours <= 10 ? `${hours} ساعات` : `${hours} ساعة`);
  if (mins) parts.push(`${mins} دقيقة`);
  return parts.join(" و") || "0";
}
