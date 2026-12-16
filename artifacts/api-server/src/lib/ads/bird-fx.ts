/**
 * Jassim Bird in a market whose ad wallet is not in JOD (owner decision 2026-12-16 11:25: «حتى لو
 * كانت العملة بغير الدينار نحسب صرف العملة ... يحسب جاسم التكلفة وتمشي الأمور طبيعي»).
 *
 * The price itself stays defined in JOD (bird-pricing.ts). Here it is converted into the wallet's
 * currency with a rate taken only from the market's commercial policy (`birdExchangeRates`, an
 * admin-set, versioned table). Nothing here calls an external rate service. A currency with no rate
 * in the policy is refused with no charge, never guessed.
 *
 * Money stays integer minor units at each currency's own precision. The conversion rounds half up
 * to the wallet currency's smallest unit, once, on the total (never line by line).
 */
import { currencyScale, minorToDecimal } from "@workspace/global";
import type { CommercialPolicy } from "../commercial-policy";
import { BIRD_PRICING_POLICY, type BirdPriceQuote } from "./bird-pricing";

/** How long the converted amount the merchant was shown stays the amount charged. */
export const BIRD_FX_LOCK_MS = 30 * 60 * 1000;

const SYMBOLS: Record<string, string> = {
  JOD: "د.أ",
  KWD: "د.ك",
  SAR: "ر.س",
  AED: "د.إ",
  QAR: "ر.ق",
  BHD: "د.ب",
  OMR: "ر.ع",
  EGP: "ج.م",
  IQD: "د.ع",
  USD: "$",
};

/** «2.165 د.ك», at the currency's own precision. */
export function formatMoneyLabel(minor: number, currencyCode: string): string {
  return `${minorToDecimal(minor, currencyCode)} ${SYMBOLS[currencyCode] ?? currencyCode}`;
}

const RATE = /^(\d{1,6})(?:\.(\d{1,6}))?$/u;

/** «0.4337» → 433700 millionths. Throws on anything that is not a plain positive decimal. */
export function rateMicros(perJod: string): bigint {
  const match = RATE.exec(perJod.trim());
  if (!match) throw new RangeError("Invalid exchange rate");
  const micros = BigInt(match[1]!) * 1_000_000n + BigInt((match[2] ?? "").padEnd(6, "0"));
  if (micros <= 0n) throw new RangeError("Invalid exchange rate");
  return micros;
}

/** JOD minor units (fils) → the target currency's minor units, rounded half up. */
export function convertJodMinor(jodMinor: number, perJod: string, currencyCode: string): number {
  if (!Number.isSafeInteger(jodMinor) || jodMinor < 0) throw new RangeError("Invalid amount");
  const targetScale = BigInt(10 ** currencyScale(currencyCode));
  const numerator = BigInt(jodMinor) * rateMicros(perJod) * targetScale;
  const denominator = BigInt(10 ** BIRD_PRICING_POLICY.minorUnitScale) * 1_000_000n;
  const result = (numerator * 2n + denominator) / (denominator * 2n);
  const value = Number(result);
  if (!Number.isSafeInteger(value) || value <= 0) throw new RangeError("Converted amount out of range");
  return value;
}

export type BirdFxRate = { currencyCode: string; perJod: string; policyVersion: number };

/** The policy's rate for the wallet currency, or null when the admin has not set one. */
export function birdFxRateFor(policy: Pick<CommercialPolicy, "birdExchangeRates" | "version">, currencyCode: string): BirdFxRate | null {
  const entry = policy.birdExchangeRates.find((item) => item.currencyCode === currencyCode);
  return entry ? { currencyCode, perJod: entry.perJod, policyVersion: policy.version } : null;
}

/**
 * What the merchant is charged for one quote: in JOD as is, elsewhere the converted total.
 * `jodMinor` is always the JOD price the merchant also sees.
 */
export type BirdCharge =
  | { kind: "SAME"; currencyCode: string; chargeMinor: number; jodMinor: number }
  | { kind: "CONVERTED"; currencyCode: string; chargeMinor: number; jodMinor: number; perJod: string; policyVersion: number }
  | { kind: "NO_RATE"; currencyCode: string; jodMinor: number };

export function birdChargeFor(quote: Pick<BirdPriceQuote, "totalMinor" | "currencyCode">, walletCurrency: string, rate: BirdFxRate | null): BirdCharge {
  if (walletCurrency === quote.currencyCode) return { kind: "SAME", currencyCode: walletCurrency, chargeMinor: quote.totalMinor, jodMinor: quote.totalMinor };
  if (!rate) return { kind: "NO_RATE", currencyCode: walletCurrency, jodMinor: quote.totalMinor };
  return {
    kind: "CONVERTED",
    currencyCode: walletCurrency,
    chargeMinor: convertJodMinor(quote.totalMinor, rate.perJod, walletCurrency),
    jodMinor: quote.totalMinor,
    perJod: rate.perJod,
    policyVersion: rate.policyVersion,
  };
}

/** «1 د.أ = 0.4337 د.ك» */
export function rateLabel(perJod: string, currencyCode: string) {
  return `1 ${SYMBOLS.JOD} = ${perJod} ${SYMBOLS[currencyCode] ?? currencyCode}`;
}

/** The price lock kept on a draft while the merchant looks at the converted amount. */
export type BirdPriceLock = {
  lock: true;
  currencyCode: string;
  durationMinutes: number;
  jodMinor: number;
  chargeMinor: number;
  perJod: string;
  policyVersion: number;
  lockedAt: string;
};

export function freshLock(value: unknown, input: { currencyCode: string; durationMinutes: number; jodMinor: number; now: Date }): BirdPriceLock | null {
  const lock = value as BirdPriceLock | null;
  if (!lock || lock.lock !== true) return null;
  if (lock.currencyCode !== input.currencyCode || lock.durationMinutes !== input.durationMinutes || lock.jodMinor !== input.jodMinor) return null;
  const at = Date.parse(lock.lockedAt);
  if (!Number.isFinite(at) || input.now.getTime() - at > BIRD_FX_LOCK_MS || at > input.now.getTime() + 60_000) return null;
  return lock;
}
