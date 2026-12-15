/**
 * Jassim Ads — the invalid-traffic thresholds, in one place.
 *
 * The rule module (`invalid-traffic.ts`) refuses to invent a threshold. This file holds the
 * thresholds the deployment runs with, and reads them from one variable so the owner can change them
 * without a code change.
 *
 * Documented defaults (launch values, owner approval pending):
 *  - more than 3 clicks from one visitor in an hour is a flood;
 *  - more than 20 clicks from one address hash in an hour is a flood;
 *  - more than 30 clicks from one user-agent hash in an hour is a flood;
 *  - a click less than 2 seconds after its impression is too soon.
 *
 * Unknown or malformed configuration falls back to the documented defaults; it never opens a wider
 * window and it never turns the check off.
 */
import type { IvtPolicy } from "./invalid-traffic.ts";

export const DEFAULT_IVT_POLICY: IvtPolicy = {
  maxClicksPerVisitor: 3,
  maxClicksPerIp: 20,
  maxClicksPerUserAgent: 30,
  minSecondsFromImpression: 2,
  windowSeconds: 60 * 60,
};

export const IVT_POLICY_VERSION = 1;

const positive = (value: unknown): number | undefined => {
  const number = typeof value === "string" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) && number > 0 ? number : undefined;
};

/** Reads `ADS_IVT_POLICY` (a JSON object) over the documented defaults. */
export function ivtPolicyFromEnv(env: Record<string, string | undefined> = process.env): IvtPolicy {
  const raw = env.ADS_IVT_POLICY?.trim();
  if (!raw) return { ...DEFAULT_IVT_POLICY };
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return { ...DEFAULT_IVT_POLICY };
  }
  if (!parsed || typeof parsed !== "object") return { ...DEFAULT_IVT_POLICY };
  return {
    maxClicksPerVisitor: positive(parsed.maxClicksPerVisitor) ?? DEFAULT_IVT_POLICY.maxClicksPerVisitor,
    maxClicksPerIp: positive(parsed.maxClicksPerIp) ?? DEFAULT_IVT_POLICY.maxClicksPerIp,
    maxClicksPerUserAgent: positive(parsed.maxClicksPerUserAgent) ?? DEFAULT_IVT_POLICY.maxClicksPerUserAgent,
    minSecondsFromImpression: positive(parsed.minSecondsFromImpression) ?? DEFAULT_IVT_POLICY.minSecondsFromImpression,
    windowSeconds: positive(parsed.windowSeconds) ?? DEFAULT_IVT_POLICY.windowSeconds,
  };
}
