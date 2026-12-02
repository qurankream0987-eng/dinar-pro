/**
 * G-UX-02 — Intelligent Search State, Suggestions & Comparison Helpers.
 *
 * Strictly presentation & navigation state only:
 * - Never creates a rival ranking/search engine.
 * - Never fabricates results or boosts paid/sponsored items.
 * - Preserves query and dynamic filters across navigation to/from product or store pages.
 */

export interface PersistedSearchState {
  query: string;
  category: string;
  fulfilment: string;
  city: string;
  inStock: boolean;
  sort: string;
}

export interface SearchSuggestion {
  label: string;
  kind: "CATEGORY" | "RECENT" | "LISTING";
}

const RETURN_KEY = "jassim:search-return:v1";
export const MAX_COMPARE_ITEMS = 4;
export const SEARCH_PAGE_SIZE = 24;

export function saveSearchReturnState(state: PersistedSearchState): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.setItem(RETURN_KEY, JSON.stringify(state));
  } catch {
    // Ignore private-mode storage restrictions.
  }
}

export function restoreSearchReturnState(): PersistedSearchState | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(RETURN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<PersistedSearchState>;
    if (!parsed || typeof parsed !== "object") return null;
    return {
      query: typeof parsed.query === "string" ? parsed.query : "",
      category: typeof parsed.category === "string" ? parsed.category : "",
      fulfilment: typeof parsed.fulfilment === "string" ? parsed.fulfilment : "",
      city: typeof parsed.city === "string" ? parsed.city : "",
      inStock: Boolean(parsed.inStock),
      sort: typeof parsed.sort === "string" ? parsed.sort : "",
    };
  } catch {
    return null;
  }
}

export function buildLiveSuggestions(input: {
  query: string;
  categories: readonly string[];
  recent: readonly string[];
  listingTitles: readonly string[];
  limit?: number;
}): SearchSuggestion[] {
  const q = input.query.trim().toLowerCase();
  if (!q) return [];
  const cap = input.limit ?? 6;
  const seen = new Set<string>([q]);
  const out: SearchSuggestion[] = [];

  const push = (label: string, kind: SearchSuggestion["kind"]) => {
    const clean = label.trim();
    const key = clean.toLowerCase();
    if (!clean || seen.has(key) || out.length >= cap) return;
    seen.add(key);
    out.push({ label: clean, kind });
  };

  for (const cat of input.categories) {
    if (cat.toLowerCase().includes(q)) push(cat, "CATEGORY");
  }
  for (const r of input.recent) {
    if (r.toLowerCase().includes(q)) push(r, "RECENT");
  }
  for (const title of input.listingTitles) {
    if (title.toLowerCase().includes(q)) push(title, "LISTING");
  }
  return out;
}

export function toggleCompareSelection(
  currentIds: readonly string[],
  offerId: string,
  maxItems = MAX_COMPARE_ITEMS,
): string[] {
  if (currentIds.includes(offerId)) {
    return currentIds.filter((id) => id !== offerId);
  }
  if (currentIds.length >= maxItems) return [...currentIds];
  return [...currentIds, offerId];
}

export function sliceProgressiveResults<T>(items: readonly T[], visibleCount: number): {
  visible: T[];
  hasMore: boolean;
  remaining: number;
} {
  const safeCount = Math.max(SEARCH_PAGE_SIZE, visibleCount);
  const visible = items.slice(0, safeCount);
  const remaining = Math.max(0, items.length - visible.length);
  return { visible, hasMore: remaining > 0, remaining };
}
