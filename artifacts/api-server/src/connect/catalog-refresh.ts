/**
 * Search S1 (2026-12-22): Jassim refreshes what connected businesses offer by itself, so their
 * products and services are already known when someone searches.
 *
 * Off unless DINAR_CONNECT_AUTO_REFRESH=true. It adds no source and no reader: each due
 * integration is synced through syncConnectCatalog, exactly as its owner would (same approval,
 * revision, site, legal-capability, rate-limit and import checks, same observation trail).
 *   - Due: an approved integration at its approved revision, of a pullable kind with an endpoint
 *     and CATALOG_READ, of an approved business whose owner still has Connect access, last
 *     attempted more than DINAR_CONNECT_AUTO_REFRESH_HOURS ago (default 6, 1–72).
 *   - Five failures in a row pause it until the owner syncs successfully by hand.
 *   - At most a few integrations per run, oldest attempt first; one failing never stops the others.
 */
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { businessProfiles, connectAuditEvents, connectIntegrations, connectPartners, db, markets } from "@workspace/db";
import { logger } from "../lib/logger";
import { resolveMarket } from "../lib/markets";
import { connectAccess, connectEnabled } from "./access-gate";
import { syncConnectCatalog } from "./catalog-pull";
import { ConnectNetwork } from "./network";

const PULLABLE = ["FEED", "API", "OAUTH", "MCP", "WEBSITE"];
const SYNC_ACTIONS = ["CATALOG_SYNC_COMPLETED", "CATALOG_SYNC_FAILED"];
export const AUTO_REFRESH_FAILURE_PAUSE = 5;

export function autoRefreshEnabled(env: NodeJS.ProcessEnv = process.env) {
  return connectEnabled(env) && env.DINAR_CONNECT_AUTO_REFRESH === "true";
}
export function autoRefreshIntervalMs(env: NodeJS.ProcessEnv = process.env) {
  const hours = Number(env.DINAR_CONNECT_AUTO_REFRESH_HOURS ?? 6);
  return Math.min(72, Math.max(1, Number.isFinite(hours) ? hours : 6)) * 3_600_000;
}

/** Pure: due when never tried or last tried long enough ago, and not paused by repeated failures. */
export function refreshDue(history: { outcome: "COMPLETED" | "FAILED"; at: Date }[], now: Date, intervalMs: number) {
  if (history.length >= AUTO_REFRESH_FAILURE_PAUSE && history.slice(0, AUTO_REFRESH_FAILURE_PAUSE).every((item) => item.outcome === "FAILED")) return false;
  const last = history[0];
  return !last || now.getTime() - last.at.getTime() >= intervalMs;
}

export type RefreshRun = { checked: number; due: number; completed: number; failed: number };

export async function refreshDueConnectCatalogs(input: { now?: Date; network?: ConnectNetwork; limit?: number } = {}): Promise<RefreshRun> {
  const now = input.now ?? new Date();
  const intervalMs = autoRefreshIntervalMs();
  const rows = await db
    .select({ id: connectIntegrations.id, revision: connectIntegrations.revision, partnerId: connectPartners.id, marketId: connectPartners.marketId, ownerId: businessProfiles.ownerUserId })
    .from(connectIntegrations)
    .innerJoin(connectPartners, eq(connectPartners.id, connectIntegrations.partnerId))
    .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
    .where(
      and(
        eq(connectIntegrations.status, "APPROVED"),
        sql`${connectIntegrations.revision} = ${connectIntegrations.approvedRevision}`,
        sql`${connectIntegrations.lifecycle} <> 'REVOKED'`,
        inArray(connectIntegrations.kind, PULLABLE),
        isNotNull(connectIntegrations.endpointUrl),
        sql`${connectIntegrations.capabilities} ? 'CATALOG_READ'`,
        eq(connectPartners.status, "APPROVED"),
      ),
    )
    .limit(500);
  const due: (typeof rows[number] & { lastAt: number })[] = [];
  for (const row of rows) {
    const history = (
      await db
        .select({ action: connectAuditEvents.action, at: connectAuditEvents.createdAt })
        .from(connectAuditEvents)
        .where(and(eq(connectAuditEvents.partnerId, row.partnerId), inArray(connectAuditEvents.action, SYNC_ACTIONS), sql`${connectAuditEvents.details} ->> 'integrationId' = ${row.id}`))
        .orderBy(desc(connectAuditEvents.createdAt))
        .limit(AUTO_REFRESH_FAILURE_PAUSE)
    ).map((item) => ({ outcome: item.action === "CATALOG_SYNC_COMPLETED" ? ("COMPLETED" as const) : ("FAILED" as const), at: item.at }));
    if (refreshDue(history, now, intervalMs)) due.push({ ...row, lastAt: history[0]?.at.getTime() ?? 0 });
  }
  due.sort((a, b) => a.lastAt - b.lastAt);
  const run: RefreshRun = { checked: rows.length, due: due.length, completed: 0, failed: 0 };
  for (const item of due.slice(0, input.limit ?? 5)) {
    try {
      const [marketRow] = await db.select().from(markets).where(eq(markets.id, item.marketId));
      if (!marketRow) continue;
      const market = await resolveMarket(marketRow);
      if (!(await connectAccess(item.ownerId, market, now)).allowed) continue;
      await syncConnectCatalog(item.ownerId, market as any, item.id, { confirm: true, expectedRevision: item.revision }, input.network, { automatic: true });
      run.completed += 1;
    } catch (error) {
      // The sync path already recorded the failure for the owner's diagnostics.
      run.failed += 1;
      logger.warn({ integrationId: item.id, code: (error as { code?: string }).code }, "Connect catalog auto refresh failed");
    }
  }
  return run;
}

/** The server's timer (every 10 minutes while enabled). Returns a stop function. */
export function startConnectCatalogRefresh(): () => void {
  if (!autoRefreshEnabled()) return () => undefined;
  const tick = () =>
    void refreshDueConnectCatalogs()
      .then((run) => {
        if (run.completed || run.failed) logger.info(run, "Connect catalog auto refresh");
      })
      .catch((err) => logger.error({ err }, "Connect catalog auto refresh unavailable; the next run will retry"));
  const timer = setInterval(tick, 10 * 60_000);
  timer.unref();
  return () => clearInterval(timer);
}
