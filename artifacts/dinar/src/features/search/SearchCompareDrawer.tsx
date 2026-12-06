import React, { memo } from "react";
import { ArrowLeftRight, MessageSquare, X } from "lucide-react";
import { FactProvenanceBadge, type CommerceSourceProvenance } from "../ai/smart-store/FactProvenanceBadge";

export interface ComparableSearchItem {
  id: string;
  title: string;
  sellerName: string;
  /** Shown only when the server explicitly supplies a verified seller/source provenance. */
  provenance?: CommerceSourceProvenance;
  priceLabel: string;
  city?: string;
  available: boolean;
}

export interface SearchCompareDrawerProps {
  items: readonly ComparableSearchItem[];
  dir?: "rtl" | "ltr";
  onRemove: (id: string) => void;
  onClear: () => void;
  onAskJassim?: (items: readonly ComparableSearchItem[]) => void;
}

/**
 * G-UX-02 — Side-by-Side Search Comparison Panel.
 *
 * Compares 2–4 real search results without mixing distinct stores or sources,
 * displaying explicit `FactProvenanceBadge` provenance and bridging seamlessly
 * into the unified JassimAI conversation.
 */
export const SearchCompareDrawer = memo(function SearchCompareDrawer({
  items,
  dir = "rtl",
  onRemove,
  onClear,
  onAskJassim,
}: SearchCompareDrawerProps) {
  if (items.length === 0) return null;
  const isEn = dir === "ltr";

  return (
    <section
      dir={dir}
      aria-label={isEn ? "Compare selected offers" : "مقارنة العروض المختارة"}
      data-testid="search-compare-drawer"
      className="mt-5 rounded-2xl border border-border bg-card/95 p-4 shadow-sm"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-bold text-foreground">
          <ArrowLeftRight size={16} aria-hidden="true" />
          <span>
            {isEn
              ? `Compare (${items.length}/4)`
              : `مقارنة العروض المختارة (${items.length}/4)`}
          </span>
        </div>
        <div className="flex items-center gap-2">
          {items.length >= 2 && onAskJassim && (
            <button
              type="button"
              data-testid="search-compare-ask-jassim"
              onClick={() => onAskJassim(items)}
              className="inline-flex min-h-11 items-center gap-1.5 rounded-xl bg-primary px-3.5 py-1.5 text-xs font-bold text-primary-foreground"
            >
              <MessageSquare size={14} aria-hidden="true" />
              {isEn ? "Ask Jassim to compare" : "اسأل جاسم عن هذه المقارنة"}
            </button>
          )}
          <button
            type="button"
            data-testid="search-compare-clear"
            onClick={onClear}
            className="inline-flex min-h-11 items-center rounded-xl border border-border px-3 py-1.5 text-xs font-semibold text-muted-foreground hover:text-foreground"
          >
            {isEn ? "Clear" : "مسح المقارنة"}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {items.map((item) => (
          <div
            key={item.id}
            data-testid={`compare-item-${item.id}`}
            className="flex flex-col justify-between gap-2 rounded-xl border border-border/70 bg-background p-3 text-xs"
          >
            <div className="space-y-1.5">
              <div className="flex items-start justify-between gap-2">
                {item.provenance ? <FactProvenanceBadge source={item.provenance} dir={dir} /> : <span />}
                <button
                  type="button"
                  aria-label={isEn ? `Remove ${item.title}` : `إزالة ${item.title}`}
                  onClick={() => onRemove(item.id)}
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted"
                >
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
              <div className="font-bold text-foreground">{item.title}</div>
              <div className="text-muted-foreground">{item.sellerName}</div>
            </div>

            <div className="space-y-1 border-t border-border/60 pt-2">
              <div className="font-extrabold tabular-nums text-foreground">
                <bdi>{item.priceLabel}</bdi>
              </div>
              <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                <span>{item.city || (isEn ? "Location unspecified" : "الموقع غير محدد")}</span>
                <span className={item.available ? "text-emerald-600 dark:text-emerald-400 font-semibold" : "text-destructive font-semibold"}>
                  {item.available ? (isEn ? "Available" : "متوفر") : (isEn ? "Out of stock" : "غير متوفر")}
                </span>
              </div>
            </div>
          </div>
        ))}
      </div>
    </section>
  );
});
