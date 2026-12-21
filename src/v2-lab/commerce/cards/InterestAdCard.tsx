import { memo, useState } from "react";
import { HelpCircle, MapPin, ShieldOff } from "lucide-react";
import { GlassCard3D } from "../../cards/GlassCard3D.tsx";
import type { GeneralInterestCategory, InterestAdMatchResult } from "../types.ts";

export interface InterestAdCardProps {
  match: InterestAdMatchResult;
  onCta?: (adId: string) => void;
  onOptOutCategory?: (category: GeneralInterestCategory) => void;
}

/**
 * Privacy-first Interest-Based Sponsored Ad Card.
 * - Clear "ممول" label
 * - "لماذا أرى هذا؟" button revealing ONE sentence + opt-out toggle for that category
 */
export const InterestAdCard = memo(function InterestAdCard({
  match,
  onCta,
  onOptOutCategory,
}: InterestAdCardProps) {
  const [showWhy, setShowWhy] = useState(false);

  if (match.blockedBySensitiveTopic || !match.ad || !match.headlineAr) {
    return null;
  }

  const ad = match.ad;

  return (
    <GlassCard3D tone="GOLD" ariaLabel={match.headlineAr} testId="commerce-interest-ad">
      <div className="p-4 space-y-3" style={{ color: "var(--v2-text-primary)" }}>
        <div className="flex items-center justify-between gap-2">
          <span
            className="rounded-full border px-2.5 py-0.5 text-[11px] font-semibold"
            style={{
              background: "var(--v2-accent-gold-bg)",
              color: "var(--v2-accent-gold)",
              borderColor: "var(--v2-accent-gold-border)",
            }}
          >
            {match.sponsoredLabelAr ?? "ممول"}
          </span>

          <button
            type="button"
            onClick={() => setShowWhy((v) => !v)}
            aria-expanded={showWhy}
            className="v2-glass-tap inline-flex min-h-[44px] items-center gap-1 rounded-full px-3 text-[12px] font-medium"
            style={{ color: "var(--v2-text-secondary)" }}
          >
            <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
            لماذا أرى هذا؟
          </button>
        </div>

        <div className="space-y-1">
          <p className="text-[12px] font-medium" style={{ color: "var(--v2-text-muted)" }}>
            {match.headlineAr}
          </p>
          <h3 className="text-[16px] font-bold leading-relaxed">{ad.titleAr}</h3>
          {(ad.city || ad.distanceKm !== undefined) && (
            <p className="inline-flex items-center gap-1 text-[12px]" style={{ color: "var(--v2-text-secondary)" }}>
              <MapPin className="h-3.5 w-3.5" aria-hidden="true" />
              {ad.city ?? "بالقرب منك"}
              {ad.distanceKm !== undefined ? ` • ${ad.distanceKm} كم` : ""}
            </p>
          )}
        </div>

        {showWhy && match.whyTextAr && (
          <div
            className="v2-glass-inset rounded-2xl p-3 space-y-2.5 text-[13px] leading-relaxed"
            style={{ color: "var(--v2-text-secondary)" }}
          >
            <p>{match.whyTextAr}</p>
            {match.optOutCategory && (
              <button
                type="button"
                onClick={() => onOptOutCategory?.(match.optOutCategory!)}
                className="v2-glass-tap inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl border text-[13px] font-semibold"
                style={{
                  borderColor: "var(--v2-tone-danger-border)",
                  background: "var(--v2-tone-danger-bg)",
                  color: "var(--v2-tone-danger-fg)",
                }}
              >
                <ShieldOff className="h-4 w-4" aria-hidden="true" />
                {match.optOutLabelAr ?? "إيقاف هذا الاهتمام"}
              </button>
            )}
          </div>
        )}

        <button
          type="button"
          onClick={() => onCta?.(ad.adId)}
          className="v2-glass-tap min-h-[44px] w-full rounded-xl px-4 text-[14px] font-semibold transition-transform active:scale-[0.98]"
          style={{
            background: "var(--v2-accent-primary)",
            color: "var(--v2-accent-primary-fg)",
          }}
        >
          {ad.ctaLabelAr}
        </button>
      </div>
    </GlassCard3D>
  );
});
