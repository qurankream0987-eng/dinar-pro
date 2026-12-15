/**
 * Jassim Ads — the season registry for seasonal campaigns (2026-12-15).
 *
 * A seasonal campaign is sold and served only inside a season this registry names for the market.
 * The registry is configuration, not code: the owner can replace it with `DINAR_AD_SEASONS` (a JSON
 * array, validated here; an invalid value is refused and the defaults stay). Each season has fixed
 * calendar dates, so nothing here guesses a date.
 *
 * Lunar seasons (Ramadan, the two Eids) move every year and are set by sighting. The defaults carry
 * the expected dates for 2027 marked `approximate: true`; the owner confirms or replaces them
 * through the same variable before any seasonal campaign is sold for them.
 *
 * Pure: the clock and the configuration are inputs.
 */
import { z } from "zod";

export type AdSeason = {
  key: string;
  labelAr: string;
  labelEn: string;
  /** Market ids the season applies to; empty means every market. */
  markets: readonly string[];
  /** Inclusive start and exclusive end, ISO dates (UTC midnight). */
  startsOn: string;
  endsOn: string;
  approximate?: boolean;
};

const SeasonSchema = z
  .object({
    key: z.string().regex(/^[a-z0-9_-]{2,40}$/),
    labelAr: z.string().min(2).max(60),
    labelEn: z.string().min(2).max(60),
    markets: z.array(z.string().regex(/^[A-Z]{2}$/)).max(30).default([]),
    startsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    endsOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    approximate: z.boolean().optional(),
  })
  .refine((season) => Date.parse(season.startsOn) < Date.parse(season.endsOn), { message: "endsOn must follow startsOn" });

export const DEFAULT_AD_SEASONS: readonly AdSeason[] = [
  { key: "ramadan-2027", labelAr: "رمضان", labelEn: "Ramadan", markets: [], startsOn: "2027-02-07", endsOn: "2027-03-09", approximate: true },
  { key: "eid-al-fitr-2027", labelAr: "عيد الفطر", labelEn: "Eid al-Fitr", markets: [], startsOn: "2027-03-09", endsOn: "2027-03-14", approximate: true },
  { key: "eid-al-adha-2027", labelAr: "عيد الأضحى", labelEn: "Eid al-Adha", markets: [], startsOn: "2027-05-15", endsOn: "2027-05-20", approximate: true },
  { key: "back-to-school-2027", labelAr: "العودة إلى المدارس", labelEn: "Back to school", markets: [], startsOn: "2027-08-10", endsOn: "2027-09-10" },
  { key: "white-friday-2027", labelAr: "الجمعة البيضاء", labelEn: "White Friday", markets: [], startsOn: "2027-11-19", endsOn: "2027-12-01" },
  { key: "year-end-2026", labelAr: "نهاية العام", labelEn: "Year end", markets: [], startsOn: "2026-12-15", endsOn: "2027-01-05" },
];

export type SeasonRegistry = { seasons: readonly AdSeason[]; source: "DEFAULT" | "CONFIGURED"; error?: string };

/** The registry in force: `DINAR_AD_SEASONS` when it is valid, the defaults otherwise. */
export function adSeasonRegistry(env: NodeJS.ProcessEnv = process.env): SeasonRegistry {
  const raw = env.DINAR_AD_SEASONS?.trim();
  if (!raw) return { seasons: DEFAULT_AD_SEASONS, source: "DEFAULT" };
  try {
    const parsed = z.array(SeasonSchema).min(1).max(100).parse(JSON.parse(raw));
    const keys = new Set(parsed.map((season) => season.key));
    if (keys.size !== parsed.length) throw new Error("duplicate season key");
    return { seasons: parsed, source: "CONFIGURED" };
  } catch (error) {
    return { seasons: DEFAULT_AD_SEASONS, source: "DEFAULT", error: error instanceof Error ? error.message.slice(0, 200) : "invalid" };
  }
}

const DAY_MS = 86_400_000;
const appliesTo = (season: AdSeason, marketId: string) => season.markets.length === 0 || season.markets.includes(marketId);

/** The season running at `at` in this market, or null. */
export function seasonAt(marketId: string, at: Date, seasons: readonly AdSeason[] = adSeasonRegistry().seasons): AdSeason | null {
  const t = at.getTime();
  return seasons.find((season) => appliesTo(season, marketId) && Date.parse(season.startsOn) <= t && t < Date.parse(season.endsOn)) ?? null;
}

/**
 * The season a campaign starting at `start` for `days` days would cover: the one running at the
 * start, or one that begins within the first half of the run (so most of the run is in season).
 * Null when the run covers no season — a seasonal campaign is then not sold.
 */
export function seasonForRun(
  marketId: string,
  start: Date,
  days: number,
  seasons: readonly AdSeason[] = adSeasonRegistry().seasons,
): AdSeason | null {
  const running = seasonAt(marketId, start, seasons);
  if (running) return running;
  const half = start.getTime() + (days * DAY_MS) / 2;
  return (
    seasons
      .filter((season) => appliesTo(season, marketId) && Date.parse(season.startsOn) > start.getTime() && Date.parse(season.startsOn) <= half)
      .sort((a, b) => Date.parse(a.startsOn) - Date.parse(b.startsOn))[0] ?? null
  );
}

/** Upcoming seasons in this market, nearest first, for the seller's answer when none is running. */
export function upcomingSeasons(marketId: string, at: Date, limit = 3, seasons: readonly AdSeason[] = adSeasonRegistry().seasons): AdSeason[] {
  return seasons
    .filter((season) => appliesTo(season, marketId) && Date.parse(season.startsOn) > at.getTime())
    .sort((a, b) => Date.parse(a.startsOn) - Date.parse(b.startsOn))
    .slice(0, limit);
}
