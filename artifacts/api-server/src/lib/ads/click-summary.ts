/**
 * Jassim Ads — the click totals a seller reads, from recorded clicks only.
 *
 * Pure: it adds up rows the server already stored. It never estimates, never fills a gap and never
 * turns "no data" into a zero that looks measured. A campaign with no recorded click returns zeros
 * and `measured: false`, and the card says so.
 */

export type RecordedClick = {
  campaignId: string;
  clickedAt: Date;
  qualified: boolean;
  flags: readonly string[];
};

export type ClickSummary = {
  measured: boolean;
  clicks: number;
  qualified: number;
  rejected: number;
  /** Count per rule, so a reviewer can see why a click was rejected. */
  byFlag: Record<string, number>;
  firstClickAt: string | null;
  lastClickAt: string | null;
};

export function summarizeClicks(rows: readonly RecordedClick[], campaignId?: string): ClickSummary {
  const own = campaignId ? rows.filter((row) => row.campaignId === campaignId) : [...rows];
  const byFlag: Record<string, number> = {};
  let qualified = 0;
  for (const row of own) {
    if (row.qualified) {
      qualified += 1;
      continue;
    }
    for (const flag of row.flags) byFlag[flag] = (byFlag[flag] ?? 0) + 1;
    if (!row.flags.length) byFlag.UNSPECIFIED = (byFlag.UNSPECIFIED ?? 0) + 1;
  }
  const times = own.map((row) => row.clickedAt.getTime()).sort((a, b) => a - b);
  return {
    measured: own.length > 0,
    clicks: own.length,
    qualified,
    rejected: own.length - qualified,
    byFlag,
    firstClickAt: times.length ? new Date(times[0]!).toISOString() : null,
    lastClickAt: times.length ? new Date(times[times.length - 1]!).toISOString() : null,
  };
}

/** The line the seller reads: both numbers, and an explicit "no clicks yet" when there are none. */
export function clickSummaryLine(summary: ClickSummary): string {
  if (!summary.measured) return "لم تُسجل نقرات على هذه الحملة بعد. لا أعرض صفرًا كأنه نتيجة مقاسة.";
  const rejected = summary.rejected ? `، منها ${summary.rejected} نقرة غير مؤهلة لم تُحتسب` : "";
  return `النقرات المسجلة: ${summary.clicks}، المؤهلة: ${summary.qualified}${rejected}.`;
}
