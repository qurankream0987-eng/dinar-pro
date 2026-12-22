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
 * Three-day trial (owner decision 2026-12-22): a signed-in account that asks Jassim for Connect in
 * the chat gets three free days, once per account (connect_trials). After them, without Go or Pro,
 * the account's Connect pauses: joining is refused and its connected tools are not offered or run.
 * Nothing is written on a binding and its data stays; a Go/Pro subscription brings it back at once.
 * Access is computed at use, from the trial row and the server's live subscription (aiPlanFor).
 *
 * A customer using a connected business's tools needs no plan: the pause follows the business
 * owner's access, never the customer's.
 */
import { eq, sql } from "drizzle-orm";
import { connectTrials, db } from "@workspace/db";
import { aiPlanFor } from "../lib/business";
import { connectError } from "./provider-registry";

export const CONNECT_TRIAL_DAYS = 3;

export const CONNECT_PLAN_REQUIRED_MESSAGE =
  "ربط نشاطك بجاسم كونكت متاح لمشتركي جاسم جو وجاسم برو، ولكل حساب تجربة مجانية ثلاثة أيام تبدأ حين تطلب كونكت من جاسم في المحادثة. لم يُنشأ شيء ولم يُخصم أي مبلغ.";

export const CONNECT_TRIAL_ENDED_MESSAGE =
  "انتهت تجربتك المجانية لجاسم كونكت. اشترك في جاسم جو أو جاسم برو ليعود ربطك فورًا؛ بياناتك وربطك محفوظان كما هما. لم يُنشأ شيء ولم يُخصم أي مبلغ.";

export function connectEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DINAR_CONNECT_ENABLED?.trim().toLowerCase() === "true";
}

export function connectPlanGateEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DINAR_CONNECT_PLAN_GATE?.trim().toLowerCase() === "true";
}

export type ConnectAccess =
  | { allowed: true; via: "GATE_OFF" | "PLAN" }
  | { allowed: true; via: "TRIAL"; endsAt: Date }
  | { allowed: false; via: "NO_TRIAL" }
  | { allowed: false; via: "TRIAL_ENDED"; endsAt: Date };

/** The account's own trial row, if it ever started one. */
export async function connectTrialOf(actorId: string) {
  const [row] = await db.select().from(connectTrials).where(eq(connectTrials.userId, actorId));
  return row ?? null;
}

/** Whether this account may use Connect as a business now: plan, running trial, or the gate off. */
export async function connectAccess(actorId: string, market: { id: string }, now = new Date()): Promise<ConnectAccess> {
  if (!connectPlanGateEnabled()) return { allowed: true, via: "GATE_OFF" };
  const { tier } = await aiPlanFor(actorId, market);
  if (tier === "BUSINESS_GO" || tier === "BUSINESS_PRO") return { allowed: true, via: "PLAN" };
  const trial = await connectTrialOf(actorId);
  if (!trial) return { allowed: false, via: "NO_TRIAL" };
  return trial.endsAt.getTime() > now.getTime() ? { allowed: true, via: "TRIAL", endsAt: trial.endsAt } : { allowed: false, via: "TRIAL_ENDED", endsAt: trial.endsAt };
}

/**
 * Starts the account's one trial (the first Connect request in the chat). A second call returns the
 * same row: the trial never restarts, whatever is asked.
 */
export async function startConnectTrial(actorId: string): Promise<{ created: boolean; startedAt: Date; endsAt: Date }> {
  const inserted = await db.execute(sql`
    INSERT INTO connect_trials (user_id, started_at, ends_at)
    VALUES (${actorId}, now(), now() + interval '3 days')
    ON CONFLICT (user_id) DO NOTHING
    RETURNING started_at, ends_at`);
  const row = inserted.rows[0] as { started_at: Date | string; ends_at: Date | string } | undefined;
  if (row) return { created: true, startedAt: new Date(row.started_at), endsAt: new Date(row.ends_at) };
  const existing = (await connectTrialOf(actorId))!;
  return { created: false, startedAt: existing.startedAt, endsAt: existing.endsAt };
}

/** Records, once, that the account was told its trial ended. True only the first time. */
export async function markConnectTrialEndedNotice(actorId: string): Promise<boolean> {
  const updated = await db.execute(sql`
    UPDATE connect_trials SET ended_notified_at = now()
    WHERE user_id = ${actorId} AND ended_notified_at IS NULL AND ends_at <= now()
    RETURNING user_id`);
  return updated.rows.length > 0;
}

/**
 * The one sentence Jassim adds to the account's first reply after its trial ended without Go/Pro
 * (owner decision 2026-12-22). Returned once per account; null otherwise, and while Connect is off.
 */
export async function connectTrialEndedNotice(actorId: string, market: { id: string }): Promise<string | null> {
  if (!connectEnabled() || !connectPlanGateEnabled()) return null;
  const trial = await connectTrialOf(actorId);
  if (!trial || trial.endedNotifiedAt || trial.endsAt.getTime() > Date.now()) return null;
  if ((await connectAccess(actorId, market)).allowed) return null;
  return (await markConnectTrialEndedNotice(actorId)) ? CONNECT_TRIAL_ENDED_MESSAGE.replace(/ لم يُنشأ شيء ولم يُخصم أي مبلغ\.$/u, "") : null;
}

/** True when this account may join Connect as a business now (always true with the plan gate off). */
export async function connectPlanAllowed(actorId: string, market: { id: string }): Promise<boolean> {
  return (await connectAccess(actorId, market)).allowed;
}

/** Throws 403 CONNECT_PLAN_REQUIRED when the plan gate is on and the account has no plan or trial. */
export async function assertConnectPlan(actorId: string, market: { id: string }): Promise<void> {
  const access = await connectAccess(actorId, market);
  if (access.allowed) return;
  const message = access.via === "TRIAL_ENDED" ? CONNECT_TRIAL_ENDED_MESSAGE : CONNECT_PLAN_REQUIRED_MESSAGE;
  throw Object.assign(connectError(403, "CONNECT_PLAN_REQUIRED", message), { expose: true });
}

/** Paths the Connect router serves; all of them disappear (404) while Connect is off. */
export function isConnectPath(path: string): boolean {
  return path === "/connect" || path.startsWith("/connect/") || path.startsWith("/admin/connect/") || path === "/smart-store/cards/from-connector";
}
