/**
 * Jassim Ads — the viewer's own per-placement ad switch (owner decision 2026-12-13).
 *
 * A paid subscriber also has one switch for all of them (`ALL_ADS`, 2026-12-26); it applies only
 * while a plan is live. A subscriber is not hidden from every ad automatically. The viewer chooses, per
 * placement, whether that kind of ad is shown. The choice is stored on the account, so it holds
 * across conversations and devices, and the serving engine reads it before it reads any campaign.
 *
 * Rules held here:
 *  - absent row = shown. The default is the product as it was, not a silent opt-out;
 *  - the list of placements comes from the catalog (`SERVED_PLACEMENTS`), so a new ad type appears
 *    in the settings card without a second settings screen and without a migration;
 *  - hiding a placement changes nothing about the campaign: no campaign is paused, cancelled or
 *    re-priced, and other viewers still see it;
 *  - a paid campaign never overrides the switch: the serving engine checks the switch first.
 *
 * Pure and deterministic: no database, no clock, no model.
 */
import { AD_PLACEMENT_LABELS, SERVED_PLACEMENTS, type AdPlacement } from "./catalog-cells.ts";

export const AD_PREFERENCES_VERSION = 1 as const;

/** Every placement the viewer can switch, in the order the card shows them. */
export const AD_PREFERENCE_PLACEMENTS: readonly AdPlacement[] = SERVED_PLACEMENTS;

/** The one switch a paid subscriber has for every kind of ad (owner decision 2026-12-26). Stored beside the kinds. */
export const ALL_ADS = "ALL";

export type AdPreferenceItem = { placement: AdPlacement; visible: boolean };
export type AdPreferences = { version: typeof AD_PREFERENCES_VERSION; items: AdPreferenceItem[] };

export function defaultAdPreferences(): AdPreferences {
  return {
    version: AD_PREFERENCES_VERSION,
    items: AD_PREFERENCE_PLACEMENTS.map((placement) => ({ placement, visible: true })),
  };
}

export const isAdPreferencePlacement = (value: unknown): value is AdPlacement =>
  typeof value === "string" && (AD_PREFERENCE_PLACEMENTS as readonly string[]).includes(value);
const isPlacement = isAdPreferencePlacement;

/**
 * Builds the viewer's preferences from stored rows. A row for a placement the catalog no longer
 * serves is ignored, and a placement with no row is shown: the stored data can never hide a new
 * placement by accident.
 */
export function adPreferencesFromRows(rows: readonly { placement: string; visible: boolean }[]): AdPreferences {
  const stored = new Map<string, boolean>();
  for (const row of rows) if (isPlacement(row.placement)) stored.set(row.placement, row.visible === true);
  return {
    version: AD_PREFERENCES_VERSION,
    items: AD_PREFERENCE_PLACEMENTS.map((placement) => ({ placement, visible: stored.get(placement) ?? true })),
  };
}

/** One change, keeping every other choice. An unknown placement changes nothing. */
export function setAdPreference(prefs: AdPreferences, placement: string, visible: boolean): AdPreferences {
  if (!isPlacement(placement)) return prefs;
  return {
    version: AD_PREFERENCES_VERSION,
    items: prefs.items.map((item) => (item.placement === placement ? { ...item, visible } : item)),
  };
}

/** Whether this viewer allows this placement. An unknown placement is not shown by this rule. */
export function placementVisible(prefs: AdPreferences, placement: string): boolean {
  const item = prefs.items.find((candidate) => candidate.placement === placement);
  return item ? item.visible : false;
}

export function hiddenPlacements(prefs: AdPreferences): AdPlacement[] {
  return prefs.items.filter((item) => !item.visible).map((item) => item.placement);
}

/** The card the conversation shows. It names the placements, never a campaign or a price. */
export function preferenceCard(prefs: AdPreferences, allAds?: { visible: boolean }) {
  return {
    kind: "ADS_PREFERENCES" as const,
    title: "إعدادات إعلاناتي",
    note: "اختر ما يظهر لك من كل نوع. إخفاء نوع لا يوقف حملة ولا يغيّر ميزانيتها، ولا يؤثر على أي مستخدم آخر.",
    /** Present only for a paid subscriber. */
    ...(allAds ? { allAds: { id: ALL_ADS, label: "كل الإعلانات", visible: allAds.visible } } : {}),
    items: prefs.items.map((item) => ({
      id: item.placement,
      label: AD_PLACEMENT_LABELS[item.placement],
      visible: item.visible,
    })),
  };
}

const HIDE = /(?:اخف|اخفي|اخفاء|اوقف|ايقاف|ايقف|لا\s+تعرض|لا\s+تظهر|بلا|بدون|ازيل|شيل)/u;
const SHOW = /(?:اظهر|اظهر|شغل|فعل|اعرض|ارجع|رجع|ابقي|خلّي|خلي|اظهار)/u;

const ALL_HIDE = /^(?:جاسم\s+)?(?:(?:اوقف|اخف|اخفي|اطفي|اطف|شيل|ازل)\s+(?:(?:كل|جميع)\s+)?(?:ال)?اعلانات|لا\s+(?:اريد|تعرض\s+لي)\s+(?:اي\s+)?(?:ال)?اعلانات|(?:بلا|بدون)\s+اعلانات)$/u;
const ALL_SHOW = /^(?:جاسم\s+)?(?:شغل|اظهر|رجع|ارجع)\s+(?:(?:كل|جميع)\s+)?(?:ال)?اعلانات$/u;

/** «أوقف كل الإعلانات»: every ad the viewer sees. «أوقف إعلاناتي» is the seller's own ads, never this. */
export function parseAllAdsCommand(message: string): { visible: boolean } | null {
  const text = plain(message);
  return ALL_HIDE.test(text) ? { visible: false } : ALL_SHOW.test(text) ? { visible: true } : null;
}

const plain = (message: string) => message
  .replace(/[\u064B-\u0652\u0670]/g, "") // a shadda or a vowel must not hide a word
  .replace(/[إأآ]/g, "ا")
  .replace(/ة/g, "ه")
  .replace(/[ىي]/g, "ي")
  .replace(/[؟?!،,؛;:.()«»"'\-]+/g, " ")
  .replace(/\s+/g, " ")
  .trim()
  .toLowerCase();

/** The placement a sentence names, if it names exactly one. */
const PLACEMENT_WORDS: [RegExp, AdPlacement][] = [
  [/(?:ال)?اعلان\s+(?:ال)?رئيسي|(?:ال)?رئيسي|(?:ال)?هيرو|hero/u, "HERO"],
  [/(?:ال)?شريط\s+(?:ال)?جانبي|(?:ال)?جانبي|sidebar/u, "SIDEBAR"],
  [/(?:شريط|شريطه)\s+(?:ال)?منتجات|(?:ال)?منتجات\s+(?:ال)?مروجه|(?:ال)?مروجه|top\s*bar|(?:ال)?شريط\s+(?:ال)?علوي/u, "TOP_BAR"],
  // Specific store/shelf/boost placements before generic words.
  [/(?:ال)?متجر\s+(?:ال)?مميز|(?:ال)?متاجر\s+(?:ال)?مميزه|featured\s*store/u, "FEATURED_STORE"],
  [/(?:تعزيز|دعم|ترويج)\s+(?:ال)?متجر(?![يى])|(?:تعزيز|دعم)\s+متاجر|store\s*boost/u, "STORE_BOOST"],
  [/(?:تعزيز|دعم|ترويج)\s+(?:ال)?منتج(?![يى])|product\s*boost/u, "PRODUCT_BOOST"],
  [/(?:رعايه|راعي)\s+(?:ال)?فئه|(?:رعايه|راعي)\s+(?:ال)?تصنيف|category\s*sponsorship/u, "CATEGORY_SPONSORSHIP"],
  [/(?:ال)?حمله\s+(?:ال)?موسميه|(?:ال)?موسمي|(?:ال)?موسميه|seasonal/u, "SEASONAL"],
  // The paid search ad is named before the generic search words, so «إعلان البحث» is not the
  // featured strip.
  [/(?:اعلان|اعلانات)\s+(?:ال)?بحث|(?:ال)?بحث\s+(?:ال)?مدفوع|sponsored\s*search/u, "SPONSORED_SEARCH"],
  [/(?:ال)?منتجات\s+(?:ال)?مميزه|(?:ال)?مميزه|featured/u, "FEATURED"],
  [/(?:ال)?سياقي|(?:ال)?سياقيه|(?:ال)?بطاقه\s+(?:ال)?اعلانيه|contextual/u, "SPONSORED_RECOMMENDATION"],
  [/(?:روح\s+بيع\s+لي)|(?:بيع\s+لي)|(?:ال)?طلبات|go\s*sell/u, "DEMAND"],
];

/**
 * Reads one natural sentence: «أخفِ الإعلان الجانبي», «أظهر شريط المنتجات», «أوقف إعلانات البحث».
 * Returns null when the sentence names no placement or no direction, so the rest of the
 * conversation keeps its routing.
 */
export function parsePreferenceCommand(message: string): { placement: AdPlacement; visible: boolean } | null {
  const text = plain(message);
  const placement = PLACEMENT_WORDS.find(([pattern]) => pattern.test(text))?.[1];
  if (!placement) return null;
  const hide = HIDE.test(text);
  const show = SHOW.test(text);
  if (hide === show) return null;
  return { placement, visible: show };
}
