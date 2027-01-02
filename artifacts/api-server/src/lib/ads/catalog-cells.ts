/**
 * Jassim Ads — the approved price cells, in one place (owner decision 2026-12-13).
 *
 * This module is the single source of the approved amounts. It holds no database handle and no
 * clock: it lists the cells, and `approved-catalog.ts` writes them into `promotion_products` for a
 * development or test market. Production prices are catalog rows an operator adds; this file is
 * the reviewed list they are checked against.
 *
 * Two kinds of cell:
 *  - FIXED: a price for a number of days (`PERIOD`), charged once.
 *  - CPC: a price per qualified click plus a daily budget cap (`dailyBudgetMinor`).
 *
 * A placement that has no serving surface yet is listed in `UNSERVED_PLACEMENTS`: its cells are
 * recorded, but `placementIsServed` is false, so the catalog refuses to sell it. A price for
 * something the product cannot show is not a product.
 *
 * Owner decision 2026-12-13: the four store and campaign types (store boost, featured store,
 * category sponsorship, seasonal) are served by ONE shared shelf inside the conversation
 * (`lib/ads/shelf.ts` + the four entries in `DISPLAY_PLACEMENTS`). They are sellable because that
 * surface exists, not because they have a price.
 *
 * The display name of `TOP_BAR` is «شريط المنتجات المروّجة» (Promoted Products Strip). The internal
 * id stays `TOP_BAR` so the approved migration 0090 and the delivery rows keep their meaning.
 */

export const AD_PLACEMENTS = [
  "HERO",
  "SIDEBAR",
  "TOP_BAR",
  "FEATURED",
  "PRODUCT_BOOST",
  "STORE_BOOST",
  "FEATURED_STORE",
  "CATEGORY_SPONSORSHIP",
  "SEASONAL",
  "SPONSORED_SEARCH",
  "SPONSORED_RECOMMENDATION",
  "DEMAND",
] as const;

export type AdPlacement = (typeof AD_PLACEMENTS)[number];

/** The user-facing name of each placement. The internal id never reaches the seller. */
export const AD_PLACEMENT_LABELS: Record<AdPlacement, string> = {
  HERO: "الإعلان الرئيسي أعلى الواجهة",
  SIDEBAR: "الإعلان الجانبي",
  TOP_BAR: "شريط المنتجات المروّجة",
  FEATURED: "المنتجات المميزة في البحث",
  PRODUCT_BOOST: "ترويج منتج في البحث والاقتراحات",
  STORE_BOOST: "ترويج متجر",
  FEATURED_STORE: "متجر مميز",
  CATEGORY_SPONSORSHIP: "رعاية فئة",
  SEASONAL: "حملة موسمية",
  SPONSORED_SEARCH: "إعلان في البحث",
  SPONSORED_RECOMMENDATION: "بطاقة إعلانية سياقية",
  DEMAND: "جاسم روح بيع لي",
};

/**
 * Placements with a real serving surface today. A placement outside this list is priced but not
 * sold: the quote and the campaign catalog refuse it with a reason, never with a silent price.
 */
export const SERVED_PLACEMENTS: readonly AdPlacement[] = [
  "HERO",
  "SIDEBAR",
  "TOP_BAR",
  "FEATURED",
  // 2026-12-15: Product Boost is its own placement, served in the labelled sponsored slots of search
  // and recommendations (never organic, never the sidebar). It is no longer stored as FEATURED.
  "PRODUCT_BOOST",
  "STORE_BOOST",
  "FEATURED_STORE",
  "CATEGORY_SPONSORSHIP",
  "SEASONAL",
  "SPONSORED_SEARCH",
  "SPONSORED_RECOMMENDATION",
  "DEMAND",
];

/** Priced, but the surface that would show them does not exist yet. */
export const UNSERVED_PLACEMENTS: readonly AdPlacement[] = AD_PLACEMENTS.filter(
  (placement) => !SERVED_PLACEMENTS.includes(placement),
);

export function placementIsServed(placement: string): boolean {
  return (SERVED_PLACEMENTS as readonly string[]).includes(placement);
}

export type AdCellKind = "FIXED" | "CPC";

export type AdCatalogCell = {
  /** Stable id used by the seed; never a price. */
  key: string;
  placement: AdPlacement;
  productType: string;
  subjectKinds: readonly ("LISTING" | "STORE")[];
  kind: AdCellKind;
  /** Days for a FIXED cell; null for a CPC cell. */
  days: number | null;
  /** JOD for a FIXED cell; JOD per qualified click for a CPC cell. */
  jod: number;
  /** CPC only: the starting daily budget cap, in JOD. */
  dailyBudgetJod?: number;
  name: string;
  description: string;
};

const fixed = (
  placement: AdPlacement,
  productType: string,
  subjectKinds: readonly ("LISTING" | "STORE")[],
  days: number,
  jod: number,
  name: string,
): AdCatalogCell => ({
  key: `${placement.toLowerCase()}-${days}d`,
  placement,
  productType,
  subjectKinds,
  kind: "FIXED",
  days,
  jod,
  name,
  description: `${AD_PLACEMENT_LABELS[placement]} لمدة ${days} ${days === 10 ? "أيام" : "يومًا"}.`,
});

const cpc = (
  placement: AdPlacement,
  productType: string,
  jod: number,
  dailyBudgetJod: number,
  name: string,
): AdCatalogCell => ({
  key: `${placement.toLowerCase()}-cpc`,
  placement,
  productType,
  subjectKinds: ["LISTING"],
  kind: "CPC",
  days: null,
  jod,
  dailyBudgetJod,
  name,
  description: `${AD_PLACEMENT_LABELS[placement]}: ${jod} د.أ لكل نقرة مؤهلة، بميزانية يومية ${dailyBudgetJod} د.أ.`,
});

const LISTING = ["LISTING"] as const;
const LISTING_AND_STORE = ["LISTING", "STORE"] as const;

/**
 * The approved cells. 30 fixed prices and 2 per-click prices: 32 cells in total.
 * These are launch prices. They are not a promise of views, clicks or sales.
 */
export const APPROVED_AD_CELLS: readonly AdCatalogCell[] = [
  // الإعلان الرئيسي — Hero
  fixed("HERO", "HERO_BANNER", LISTING_AND_STORE, 3, 8, "الإعلان الرئيسي — 3 أيام"),
  fixed("HERO", "HERO_BANNER", LISTING_AND_STORE, 7, 15, "الإعلان الرئيسي — 7 أيام"),
  fixed("HERO", "HERO_BANNER", LISTING_AND_STORE, 14, 27, "الإعلان الرئيسي — 14 يومًا"),
  // الإعلان الجانبي — Sidebar
  fixed("SIDEBAR", "SIDEBAR_AD", LISTING_AND_STORE, 7, 4, "الإعلان الجانبي — 7 أيام"),
  fixed("SIDEBAR", "SIDEBAR_AD", LISTING_AND_STORE, 14, 7, "الإعلان الجانبي — 14 يومًا"),
  fixed("SIDEBAR", "SIDEBAR_AD", LISTING_AND_STORE, 30, 12, "الإعلان الجانبي — 30 يومًا"),
  // شريط المنتجات المروّجة — Promoted Products Strip (internal id TOP_BAR)
  fixed("TOP_BAR", "TOP_BAR_AD", LISTING, 3, 3, "شريط المنتجات المروّجة — 3 أيام"),
  fixed("TOP_BAR", "TOP_BAR_AD", LISTING, 7, 6, "شريط المنتجات المروّجة — 7 أيام"),
  fixed("TOP_BAR", "TOP_BAR_AD", LISTING, 14, 10, "شريط المنتجات المروّجة — 14 يومًا"),
  fixed("TOP_BAR", "TOP_BAR_AD", LISTING, 30, 18, "شريط المنتجات المروّجة — 30 يومًا"),
  // ترويج منتج — Product Boost
  fixed("PRODUCT_BOOST", "PRODUCT_BOOST", LISTING, 3, 2, "ترويج منتج — 3 أيام"),
  fixed("PRODUCT_BOOST", "PRODUCT_BOOST", LISTING, 7, 4, "ترويج منتج — 7 أيام"),
  fixed("PRODUCT_BOOST", "PRODUCT_BOOST", LISTING, 14, 7, "ترويج منتج — 14 يومًا"),
  fixed("PRODUCT_BOOST", "PRODUCT_BOOST", LISTING, 30, 12, "ترويج منتج — 30 يومًا"),
  // ترويج متجر — Store Boost
  fixed("STORE_BOOST", "STORE_BOOST", ["STORE"], 7, 8, "ترويج متجر — 7 أيام"),
  fixed("STORE_BOOST", "STORE_BOOST", ["STORE"], 14, 14, "ترويج متجر — 14 يومًا"),
  fixed("STORE_BOOST", "STORE_BOOST", ["STORE"], 30, 25, "ترويج متجر — 30 يومًا"),
  // متجر مميز — Featured Store
  fixed("FEATURED_STORE", "FEATURED_STORE", ["STORE"], 7, 15, "متجر مميز — 7 أيام"),
  fixed("FEATURED_STORE", "FEATURED_STORE", ["STORE"], 14, 27, "متجر مميز — 14 يومًا"),
  fixed("FEATURED_STORE", "FEATURED_STORE", ["STORE"], 30, 45, "متجر مميز — 30 يومًا"),
  // رعاية فئة — Category Sponsorship
  fixed("CATEGORY_SPONSORSHIP", "CATEGORY_SPONSORSHIP", LISTING, 7, 20, "رعاية فئة — 7 أيام"),
  fixed("CATEGORY_SPONSORSHIP", "CATEGORY_SPONSORSHIP", LISTING, 14, 35, "رعاية فئة — 14 يومًا"),
  fixed("CATEGORY_SPONSORSHIP", "CATEGORY_SPONSORSHIP", LISTING, 30, 60, "رعاية فئة — 30 يومًا"),
  // حملة موسمية — Seasonal Campaign
  fixed("SEASONAL", "SEASONAL_CAMPAIGN", LISTING, 7, 50, "حملة موسمية — 7 أيام"),
  fixed("SEASONAL", "SEASONAL_CAMPAIGN", LISTING, 14, 100, "حملة موسمية — 14 يومًا"),
  fixed("SEASONAL", "SEASONAL_CAMPAIGN", LISTING, 30, 180, "حملة موسمية — 30 يومًا"),
  // جاسم روح بيع لي — Go Sell
  fixed("DEMAND", "DEMAND_CAPTURE", LISTING, 7, 4, "جاسم روح بيع لي — 7 أيام"),
  fixed("DEMAND", "DEMAND_CAPTURE", LISTING, 10, 5, "جاسم روح بيع لي — 10 أيام"),
  fixed("DEMAND", "DEMAND_CAPTURE", LISTING, 20, 9, "جاسم روح بيع لي — 20 يومًا"),
  fixed("DEMAND", "DEMAND_CAPTURE", LISTING, 30, 12, "جاسم روح بيع لي — 30 يومًا"),
  // الإعلان في البحث — Sponsored Search (per qualified click)
  cpc("SPONSORED_SEARCH", "SPONSORED_SEARCH", 0.1, 1, "إعلان في البحث — لكل نقرة"),
  // البطاقة الإعلانية السياقية — Contextual Sponsored Card (per qualified click)
  cpc("SPONSORED_RECOMMENDATION", "SPONSORED_RECOMMENDATION", 0.12, 2, "بطاقة إعلانية سياقية — لكل نقرة"),
];

export const APPROVED_FIXED_CELL_COUNT = APPROVED_AD_CELLS.filter((cell) => cell.kind === "FIXED").length;
export const APPROVED_CPC_CELL_COUNT = APPROVED_AD_CELLS.filter((cell) => cell.kind === "CPC").length;

/**
 * Checks the approved list itself. Returns the problems it finds; an empty list means the list is
 * consistent. It is a data check, not a price check: it never changes an amount.
 */
export function validateApprovedCells(cells: readonly AdCatalogCell[] = APPROVED_AD_CELLS): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const cell of cells) {
    if (!AD_PLACEMENTS.includes(cell.placement)) problems.push(`${cell.key}: unknown placement ${cell.placement}`);
    if (!(cell.jod > 0)) problems.push(`${cell.key}: price must be positive`);
    if (cell.kind === "FIXED") {
      if (!Number.isInteger(cell.days) || (cell.days as number) < 1) problems.push(`${cell.key}: days must be a positive integer`);
      const slot = `${cell.placement}|${cell.days}`;
      if (seen.has(slot)) problems.push(`${cell.key}: two fixed cells for ${cell.placement} ${cell.days} days`);
      seen.add(slot);
    } else {
      if (cell.days !== null) problems.push(`${cell.key}: a per-click cell has no duration`);
      if (!(cell.dailyBudgetJod && cell.dailyBudgetJod > 0)) problems.push(`${cell.key}: a per-click cell needs a daily budget`);
    }
    if (cell.placement === "TOP_BAR" && cell.subjectKinds.includes("STORE"))
      problems.push(`${cell.key}: a store may not use the promoted products strip`);
    if (cell.subjectKinds.length === 0) problems.push(`${cell.key}: a cell needs at least one subject kind`);
  }
  return problems;
}
