import { memo, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { GlassCard3D } from "../../cards/GlassCard3D.tsx";
import {
  IMPRESSION_MIN_RATIO,
  createCarouselState,
  goToSlide,
  pauseCarouselOnTouch,
  tickCarousel,
  updateVisibility,
} from "../promo-carousel.ts";
import type { PromoSlide } from "../types.ts";

export interface PromoCarouselCardProps {
  slides: PromoSlide[];
  onSlideClick?: (slide: PromoSlide) => void;
  onImpression?: (adId: string) => void;
}

/**
 * Promo Carousel glass card:
 * - Max 3 slides
 * - Rotate every 6s, pause on touch, resume after 10s idle
 * - No auto-rotate with prefers-reduced-motion (dots + swipe only)
 * - Fires onImpression only after >=1s visible at >=50% on screen
 */
export const PromoCarouselCard = memo(function PromoCarouselCard({
  slides,
  onSlideClick,
  onImpression,
}: PromoCarouselCardProps) {
  const reducedMotion = Boolean(useReducedMotion());
  const containerRef = useRef<HTMLDivElement>(null);
  const impressionSentRef = useRef<Set<string>>(new Set());
  const touchStartXRef = useRef<number | null>(null);

  const [state, setState] = useState(() =>
    createCarouselState(slides, { reducedMotion, nowMs: Date.now() }),
  );

  // Sync reducedMotion changes
  useEffect(() => {
    setState((prev) => ({ ...prev, reducedMotion }));
  }, [reducedMotion]);

  // 1s ticker drives both 6s auto-rotate / 10s resume and 1s viewability threshold
  useEffect(() => {
    const id = window.setInterval(() => {
      const now = Date.now();
      setState((prev) => {
        const ticked = tickCarousel(prev, now);
        const active = ticked.slides[ticked.activeIndex];
        if (
          active &&
          ticked.visibilityRatio >= IMPRESSION_MIN_RATIO &&
          !impressionSentRef.current.has(active.adId)
        ) {
          const since = ticked.visibleSinceByAdId[active.adId];
          if (since !== undefined && now - since >= 1_000) {
            impressionSentRef.current.add(active.adId);
            onImpression?.(active.adId);
          }
        }
        return ticked;
      });
    }, 500);
    return () => window.clearInterval(id);
  }, [onImpression]);

  // Observe real intersection ratio >= 50%
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setState((prev) => updateVisibility(prev, entry.intersectionRatio, Date.now()));
      },
      { threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const active = state.slides[state.activeIndex];
  if (!active) return null;

  return (
    <div
      ref={containerRef}
      onPointerDown={(e) => {
        touchStartXRef.current = e.clientX;
        setState((prev) => pauseCarouselOnTouch(prev, Date.now()));
      }}
      onPointerUp={(e) => {
        if (touchStartXRef.current === null) return;
        const dx = e.clientX - touchStartXRef.current;
        touchStartXRef.current = null;
        if (Math.abs(dx) > 40) {
          setState((prev) => goToSlide(prev, prev.activeIndex + (dx > 0 ? -1 : 1), Date.now()));
        }
      }}
    >
      <GlassCard3D tone="GOLD" ariaLabel="إعلانات ممولة" testId="commerce-promo-carousel">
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
              {active.sponsoredLabelAr}
            </span>
            <span className="text-[11px]" style={{ color: "var(--v2-text-muted)" }}>
              {reducedMotion ? "تحريك يدوي" : state.paused ? "متوقف مؤقتاً" : "يتجدد كل 6 ثوانٍ"}
            </span>
          </div>

          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={active.adId}
              initial={reducedMotion ? false : { opacity: 0, x: -16 }}
              animate={{ opacity: 1, x: 0 }}
              exit={reducedMotion ? undefined : { opacity: 0, x: 16 }}
              transition={{ type: "spring", stiffness: 320, damping: 30 }}
              className="space-y-2"
            >
              <h3 className="text-[16px] font-bold leading-relaxed">{active.titleAr}</h3>
              {active.subtitleAr && (
                <p className="text-[13px] leading-relaxed" style={{ color: "var(--v2-text-secondary)" }}>
                  {active.subtitleAr}
                </p>
              )}
              <button
                type="button"
                onClick={() => onSlideClick?.(active)}
                className="v2-glass-tap min-h-[44px] rounded-xl px-4 text-[14px] font-semibold transition-transform active:scale-95"
                style={{
                  background: "var(--v2-accent-primary)",
                  color: "var(--v2-accent-primary-fg)",
                }}
              >
                {active.ctaLabelAr}
              </button>
            </motion.div>
          </AnimatePresence>

          {state.slides.length > 1 && (
            <div className="flex items-center justify-center gap-2 pt-1" role="tablist" aria-label="شرائح الإعلان">
              {state.slides.map((slide, idx) => {
                const selected = idx === state.activeIndex;
                return (
                  <button
                    key={slide.adId}
                    type="button"
                    role="tab"
                    aria-selected={selected}
                    aria-label={`الشريحة ${idx + 1}`}
                    onClick={() => setState((prev) => goToSlide(prev, idx, Date.now()))}
                    className="inline-flex h-11 w-11 items-center justify-center rounded-full"
                  >
                    <span
                      className="block h-2.5 rounded-full transition-all"
                      style={{
                        width: selected ? 22 : 8,
                        background: selected ? "var(--v2-accent-gold)" : "var(--v2-glass-border-strong)",
                      }}
                    />
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </GlassCard3D>
    </div>
  );
});
