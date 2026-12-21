/**
 * Module 5 — Smart Complementary Product Suggestions Engine.
 * - Suggests complementary products (e.g. shampoo -> towel) using:
 *   1. CO_PURCHASE (highest weight)
 *   2. CO_VIEW (medium weight)
 *   3. COMPLEMENTARY_CATEGORY (baseline fallback)
 * - Paid suggestions are clearly labelled "ممول".
 * - Strictly MAX ONE suggestion per reply.
 */
import type {
  CatalogProduct,
  CoActivityGraph,
  SmartSuggestion,
  SuggestionSource,
} from "./types.ts";

export const MAX_SUGGESTIONS_PER_REPLY = 1;

export const DEFAULT_COMPLEMENTARY_CATEGORIES: Record<string, string[]> = {
  shampoo: ["towel", "conditioner", "hairbrush"],
  phone: ["phone_case", "charger", "screen_protector"],
  laptop: ["laptop_bag", "mouse", "cooling_pad"],
  coffee_maker: ["coffee_beans", "mug", "milk_frother"],
  camera: ["memory_card", "tripod", "camera_bag"],
  shoes: ["socks", "shoe_care"],
  bed: ["pillow", "bedsheet", "blanket"],
  grill: ["charcoal", "grill_tools"],
  sports_wear: ["water_bottle", "gym_bag"],
  food_burger: ["fries", "soft_drink"],
};

const SOURCE_WEIGHT: Record<SuggestionSource, number> = {
  CO_PURCHASE: 100,
  CO_VIEW: 60,
  COMPLEMENTARY_CATEGORY: 35,
};

function buildReasonAr(source: SuggestionSource, baseTitleAr: string): string {
  switch (source) {
    case "CO_PURCHASE":
      return `كثيرون اشتروا هذا مع ${baseTitleAr}`;
    case "CO_VIEW":
      return `مكمل شائع يُشاهد مع ${baseTitleAr}`;
    case "COMPLEMENTARY_CATEGORY":
      return `يكمّل اختيارك من ${baseTitleAr}`;
  }
}

export function getSmartSuggestion(
  baseProduct: CatalogProduct,
  catalog: CatalogProduct[],
  graph: CoActivityGraph,
  excludeProductIds: string[] = [],
): SmartSuggestion | null {
  const excluded = new Set([baseProduct.productId, ...excludeProductIds]);
  const byId = new Map(catalog.map((p) => [p.productId, p]));

  const ranked: SmartSuggestion[] = [];

  const pushCandidate = (product: CatalogProduct, source: SuggestionSource, rankIndex: number) => {
    if (excluded.has(product.productId)) return;
    if (product.category === baseProduct.category && source === "COMPLEMENTARY_CATEGORY") return;
    const paidBoost = product.paid ? 5 : 0;
    const score = SOURCE_WEIGHT[source] - Math.min(rankIndex, 20) + paidBoost;
    ranked.push({
      product,
      source,
      score,
      paid: Boolean(product.paid),
      ...(product.paid ? { sponsoredLabelAr: "ممول" as const } : {}),
      reasonAr: buildReasonAr(source, baseProduct.titleAr),
    });
  };

  // 1. Co-purchase
  (graph.coPurchase[baseProduct.productId] ?? []).forEach((id, idx) => {
    const p = byId.get(id);
    if (p) pushCandidate(p, "CO_PURCHASE", idx);
  });

  // 2. Co-view
  (graph.coView[baseProduct.productId] ?? []).forEach((id, idx) => {
    const p = byId.get(id);
    if (p) pushCandidate(p, "CO_VIEW", idx);
  });

  // 3. Complementary categories
  const compCats =
    graph.complementaryCategories[baseProduct.category] ??
    DEFAULT_COMPLEMENTARY_CATEGORIES[baseProduct.category] ??
    [];
  compCats.forEach((cat, idx) => {
    for (const p of catalog) {
      if (p.category === cat) {
        pushCandidate(p, "COMPLEMENTARY_CATEGORY", idx);
      }
    }
  });

  if (ranked.length === 0) return null;

  // Deduplicate keeping highest score per product
  const bestById = new Map<string, SmartSuggestion>();
  for (const s of ranked) {
    const prev = bestById.get(s.product.productId);
    if (!prev || s.score > prev.score) {
      bestById.set(s.product.productId, s);
    }
  }

  return [...bestById.values()].sort((a, b) => b.score - a.score)[0] ?? null;
}

/** Always enforces max 1 suggestion per reply. */
export function getSmartSuggestionsForReply(
  baseProduct: CatalogProduct,
  catalog: CatalogProduct[],
  graph: CoActivityGraph,
  excludeProductIds: string[] = [],
): SmartSuggestion[] {
  const one = getSmartSuggestion(baseProduct, catalog, graph, excludeProductIds);
  return one ? [one].slice(0, MAX_SUGGESTIONS_PER_REPLY) : [];
}
