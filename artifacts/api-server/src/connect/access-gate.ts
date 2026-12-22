/**
 * Jassim Connect access gate (owner decisions 2026-12-22).
 *
 *   DINAR_CONNECT_ENABLED   off by default: every Connect route answers 404 and the chat offers no
 *                           Connect tool, so Connect stays hidden in production until the owner
 *                           switches it on.
 *   DINAR_CONNECT_PLAN_GATE off by default: when on, joining Connect as a business (registering a
 *                           partner, adding a site, importing tools, sealing a key, starting OAuth)
 *                           needs a live Jassim Go or Jassim Pro subscription. Switch it on together
 *                           with activating Go and Pro; before that it would refuse every business.
 *
 * Using a connected business's tools stays open to every signed-in person: the gate is on joining,
 * never on being a customer. The tier comes only from the server's live subscription (aiPlanFor).
 */
import { aiPlanFor } from "../lib/business";
import { connectError } from "./provider-registry";

export const CONNECT_PLAN_REQUIRED_MESSAGE =
  "ربط نشاطك بجاسم كونكت متاح لمشتركي جاسم جو وجاسم برو. لم يُنشأ شيء ولم يُخصم أي مبلغ.";

export function connectEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DINAR_CONNECT_ENABLED?.trim().toLowerCase() === "true";
}

export function connectPlanGateEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DINAR_CONNECT_PLAN_GATE?.trim().toLowerCase() === "true";
}

/** True when this account may join Connect as a business now (always true with the plan gate off). */
export async function connectPlanAllowed(actorId: string, market: { id: string }): Promise<boolean> {
  if (!connectPlanGateEnabled()) return true;
  const { tier } = await aiPlanFor(actorId, market);
  return tier === "BUSINESS_GO" || tier === "BUSINESS_PRO";
}

/** Throws 403 CONNECT_PLAN_REQUIRED when the plan gate is on and the account is not Go/Pro. */
export async function assertConnectPlan(actorId: string, market: { id: string }): Promise<void> {
  if (!(await connectPlanAllowed(actorId, market))) throw Object.assign(connectError(403, "CONNECT_PLAN_REQUIRED", CONNECT_PLAN_REQUIRED_MESSAGE), { expose: true });
}

/** Paths the Connect router serves; all of them disappear (404) while Connect is off. */
export function isConnectPath(path: string): boolean {
  return path === "/connect" || path.startsWith("/connect/") || path.startsWith("/admin/connect/") || path === "/smart-store/cards/from-connector";
}
