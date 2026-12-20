/**
 * Guest policy v2 (owner decisions 2026-12-20), behind DINAR_GUEST_POLICY_V2=true (acceptance only
 * until approved for production):
 *  - a server-issued guest id in a signed, HttpOnly cookie identifies a visitor's allowance instead
 *    of the client address; it is replaced (rotated) when the visitor signs in or signs up;
 *  - the guest allowance renews every UTC day: 10 model replies and at most 15k tokens a day;
 *  - a per-address daily ceiling on guest model replies stops one address minting fresh ids;
 *  - market search, browsing and failed requests are never counted (unchanged machinery).
 * Without the flag every guest keeps the previous address-keyed allowance and period.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, Response } from "express";
import { commercialSignature } from "./commercial-policy";
import { consumeShardedRateLimit, shardedRateLimitReached } from "./auth-rate-limiter";

export const GUEST_ID_COOKIE = "bdinar_guest";
const GUEST_ID_MAX_AGE_MS = 30 * 86_400_000;
const ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export function guestPolicyV2(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DINAR_GUEST_POLICY_V2 === "true";
}

const boundedInt = (raw: string | undefined, fallback: number, min: number, max: number) => {
  const value = Number(raw);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
};

/** Daily guest token ceiling (default 15k) applied on top of the policy's GUEST allowance. */
export function guestDailyTokens(env: NodeJS.ProcessEnv = process.env): number {
  return boundedInt(env.DINAR_GUEST_DAILY_TOKENS, 15_000, 1_000, 1_000_000);
}

/** Guest model replies one client address may start per UTC day (default 50, for shared networks). */
export function guestIpDailyLimit(env: NodeJS.ProcessEnv = process.env): number {
  return boundedInt(env.DINAR_GUEST_IP_DAILY_LIMIT, 50, 10, 10_000);
}

/** Seconds until the next UTC midnight: the guest allowance and the address ceiling renew then. */
export function secondsToUtcMidnight(now = new Date()): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

const sign = (id: string) => commercialSignature("guest-id", id).slice(0, 32);

function verified(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const [id, signature] = raw.split(".");
  if (!id || !signature || !ID_PATTERN.test(id)) return undefined;
  const expected = Buffer.from(sign(id));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given) ? id : undefined;
}

const cookieOptions = () => ({
  httpOnly: true,
  sameSite: "lax" as const,
  secure: process.env.NODE_ENV === "production",
  path: "/",
});

/**
 * The visitor's guest id: the signed cookie when it verifies, otherwise a new random id that is
 * set on the response. The id is opaque and holds no personal data.
 */
export function guestIdFor(req: Request, res: Response): string {
  const existing = verified(req.cookies?.[GUEST_ID_COOKIE]);
  if (existing) return existing;
  const id = randomBytes(16).toString("base64url");
  res.cookie(GUEST_ID_COOKIE, `${id}.${sign(id)}`, { ...cookieOptions(), maxAge: GUEST_ID_MAX_AGE_MS });
  return id;
}

/** Rotation on sign-in / sign-up: the account starts its own allowance; the next visit gets a new id. */
export function clearGuestId(res: Response): void {
  res.clearCookie(GUEST_ID_COOKIE, cookieOptions());
}

const ADDRESS_SCOPE = "guest-ai-daily-ip";

/**
 * Whether a client address already used its daily ceiling of guest model replies (renews at UTC
 * midnight). Read-only: checked only after the visitor's own allowance accepted the request, so a
 * visitor whose own allowance is spent, or whose requests are refused or fail, never uses up the
 * address's share for others on the same network. Off without guest policy v2; a counter failure
 * never blocks a guest.
 */
export async function guestAddressDayLimited(clientIp: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  if (!guestPolicyV2(env)) return false;
  return shardedRateLimitReached({ scope: ADDRESS_SCOPE, value: clientIp }, guestIpDailyLimit(env)).catch(() => false);
}

/** Counts one successful guest model reply against the client address (only after SUCCESS). */
export async function countGuestAddressReply(clientIp: string, env: NodeJS.ProcessEnv = process.env): Promise<void> {
  if (!guestPolicyV2(env)) return;
  await consumeShardedRateLimit({ scope: ADDRESS_SCOPE, value: clientIp }, secondsToUtcMidnight(), guestIpDailyLimit(env)).catch(() => null);
}
