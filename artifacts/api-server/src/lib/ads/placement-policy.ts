/**
 * Jassim Ads — which subject a placement may promote (owner decision D2, 2026-12-12).
 *
 * The decision: TOP_BAR is for product/listing promotions only; a store is never eligible for
 * TOP_BAR. HERO and SIDEBAR sell both a listing and a store.
 *
 * Why this rule lives here and not in a CHECK: the approved migration 0089 widened
 * `store_promotions.placement_snapshot` and `promotion_products.subject_kinds` to accept TOP_BAR
 * (and a STORE subject on TOP_BAR). The owner forbade rewriting that migration and any new one in
 * this batch, so the rule is enforced in one place in the application and the catalog validation:
 *   - `quoteCampaignDraft` reads the same rule for the conversational quote;
 *   - `placementCatalog` / `placementAvailability` read it for the paid campaign catalog.
 * A catalog row that wrongly claims STORE on TOP_BAR is still refused: the rule wins over the row.
 *
 * Pure and deterministic: no database, no network, no price.
 */

export type PlacementSubjectKind = "LISTING" | "STORE";

/**
 * The owner-approved subject kinds per placement. `null` means this file makes no rule and the
 * catalog row's own `subjectKinds` decide.
 */
export const PLACEMENT_SUBJECT_KINDS: Readonly<Record<string, readonly PlacementSubjectKind[]>> = {
  HERO: ["LISTING", "STORE"],
  SIDEBAR: ["LISTING", "STORE"],
  TOP_BAR: ["LISTING"],
  // Product Boost promotes one listing; a store has its own Store Boost.
  PRODUCT_BOOST: ["LISTING"],
  // The shared shelf (owner decision 2026-12-13): two store shapes and two campaign shapes.
  STORE_BOOST: ["STORE"],
  FEATURED_STORE: ["STORE"],
  CATEGORY_SPONSORSHIP: ["LISTING"],
  SEASONAL: ["LISTING"],
};

/** The placements a store may buy. TOP_BAR is deliberately absent. */
export const STORE_SELLABLE_PLACEMENTS = ["HERO", "SIDEBAR", "STORE_BOOST", "FEATURED_STORE"] as const;

/**
 * Whether a store may be served on this placement. The serving queries read this too, so a row
 * written before the rule (a legacy STORE row on TOP_BAR) is refused on read, not only on sale.
 */
export function storePlacementMayServe(placement: string): boolean {
  return (STORE_SELLABLE_PLACEMENTS as readonly string[]).includes(placement);
}

/** The subject kinds the owner allows on one placement, or null when this file sets no rule. */
export function placementSubjectKinds(placement: string): readonly PlacementSubjectKind[] | null {
  return PLACEMENT_SUBJECT_KINDS[placement] ?? null;
}

/**
 * Whether this subject may use this placement. The catalog row's own kinds are required as well
 * when they are given: this rule can refuse, it never grants more than the row allows.
 */
export function subjectMayUsePlacement(
  placement: string,
  kind: PlacementSubjectKind,
  catalogKinds?: readonly PlacementSubjectKind[],
): boolean {
  const allowed = placementSubjectKinds(placement);
  if (!allowed) return catalogKinds ? catalogKinds.includes(kind) : true;
  return allowed.includes(kind) && (catalogKinds ? catalogKinds.includes(kind) : true);
}
