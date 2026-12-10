/**
 * Jassim Ads — campaign reporting (AD-07).
 *
 * Pure and deterministic: it adds up rows the campaign engine already recorded. It holds no price
 * and no exchange rate; spend is the recorded minor-unit amount, summed as an integer.
 *
 * Invalid clicks come from `invalid-traffic.ts`. The report shows total clicks and valid clicks
 * side by side: it never hides a number and never re-prices anything.
 */

export type AdDayRow = {
  campaignId: string;
  /** Calendar day as YYYY-MM-DD, in the market's own time zone, decided by the caller. */
  day: string;
  impressions: number;
  clicks: number;
  invalidClicks: number;
  spendMinor: number;
};

export type AdCampaignReport = {
  campaignId: string;
  impressions: number;
  clicks: number;
  invalidClicks: number;
  validClicks: number;
  spendMinor: number;
  /** Percent of valid clicks to impressions, rounded to two decimals. 0 when there are none. */
  ctrPercent: number;
  days: number;
  daily: AdDayRow[];
};

const isCount = (value: number) => Number.isInteger(value) && value >= 0;

export function aggregateCampaignReport(
  campaignId: string,
  rows: readonly AdDayRow[],
): AdCampaignReport | { error: "ROW_INVALID"; day: string } {
  const daily: AdDayRow[] = [];
  let impressions = 0;
  let clicks = 0;
  let invalidClicks = 0;
  let spendMinor = 0;
  for (const row of rows) {
    if (row.campaignId !== campaignId) continue;
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(row.day) ||
      ![row.impressions, row.clicks, row.invalidClicks, row.spendMinor].every(isCount) ||
      row.invalidClicks > row.clicks
    ) {
      return { error: "ROW_INVALID", day: row.day };
    }
    daily.push({ ...row });
    impressions += row.impressions;
    clicks += row.clicks;
    invalidClicks += row.invalidClicks;
    spendMinor += row.spendMinor;
  }
  daily.sort((a, b) => a.day.localeCompare(b.day));
  const validClicks = clicks - invalidClicks;
  const ctrPercent = impressions > 0 ? Math.round((validClicks / impressions) * 10000) / 100 : 0;
  return {
    campaignId,
    impressions,
    clicks,
    invalidClicks,
    validClicks,
    spendMinor,
    ctrPercent,
    days: daily.length,
    daily,
  };
}
