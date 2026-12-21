/**
 * Module 3 — Promo Carousel Rotation & Viewability Engine.
 * - Max 3 slides per promo card.
 * - Auto-rotate every 6s (6000ms).
 * - Pause on touch/interaction, resume after 10s (10000ms) idle.
 * - No auto-rotate when prefers-reduced-motion is enabled (dots + swipe only).
 * - Count an impression ONLY after 1s (1000ms) visible AND >= 50% on screen.
 * - Frequency cap: same ad max 3 times per day per user.
 */
import type { ImpressionLedger, PromoCarouselState, PromoSlide } from "./types.ts";

export const MAX_PROMO_SLIDES = 3;
export const ROTATE_INTERVAL_MS = 6_000;
export const RESUME_IDLE_MS = 10_000;
export const IMPRESSION_MIN_VISIBLE_MS = 1_000;
export const IMPRESSION_MIN_RATIO = 0.5;
export const MAX_IMPRESSIONS_PER_AD_PER_DAY = 3;

export function utcDayKey(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

export function createImpressionLedger(): ImpressionLedger {
  return { counts: {} };
}

function ledgerKey(userId: string, adId: string, nowMs: number): string {
  return `${userId}:${adId}:${utcDayKey(nowMs)}`;
}

export function getDailyImpressionCount(
  ledger: ImpressionLedger,
  userId: string,
  adId: string,
  nowMs: number,
): number {
  return ledger.counts[ledgerKey(userId, adId, nowMs)] ?? 0;
}

export function isAdCapped(
  ledger: ImpressionLedger,
  userId: string,
  adId: string,
  nowMs: number,
): boolean {
  return getDailyImpressionCount(ledger, userId, adId, nowMs) >= MAX_IMPRESSIONS_PER_AD_PER_DAY;
}

export function filterEligibleSlides(
  slides: PromoSlide[],
  ledger: ImpressionLedger,
  userId: string,
  nowMs: number,
): PromoSlide[] {
  return slides
    .filter((slide) => !isAdCapped(ledger, userId, slide.adId, nowMs))
    .slice(0, MAX_PROMO_SLIDES);
}

export function createCarouselState(
  slides: PromoSlide[],
  options: { reducedMotion?: boolean; nowMs?: number } = {},
): PromoCarouselState {
  return {
    slides: slides.slice(0, MAX_PROMO_SLIDES),
    activeIndex: 0,
    paused: false,
    reducedMotion: Boolean(options.reducedMotion),
    visibleSinceByAdId: {},
    visibilityRatio: 0,
    ...(options.nowMs !== undefined ? { lastInteractionAt: options.nowMs } : {}),
  };
}

export function pauseCarouselOnTouch(
  state: PromoCarouselState,
  nowMs: number,
): PromoCarouselState {
  return {
    ...state,
    paused: true,
    pausedAt: nowMs,
    lastInteractionAt: nowMs,
  };
}

export function goToSlide(
  state: PromoCarouselState,
  index: number,
  nowMs: number,
): PromoCarouselState {
  if (state.slides.length === 0) return state;
  const wrapped = ((index % state.slides.length) + state.slides.length) % state.slides.length;
  return {
    ...state,
    activeIndex: wrapped,
    paused: true,
    pausedAt: nowMs,
    lastInteractionAt: nowMs,
  };
}

export function tickCarousel(state: PromoCarouselState, nowMs: number): PromoCarouselState {
  if (state.slides.length <= 1 || state.reducedMotion) return state;

  if (state.paused) {
    const idleStart = state.lastInteractionAt ?? state.pausedAt ?? nowMs;
    if (nowMs - idleStart < RESUME_IDLE_MS) return state;
    return {
      ...state,
      paused: false,
      pausedAt: undefined,
      activeIndex: (state.activeIndex + 1) % state.slides.length,
      lastInteractionAt: nowMs,
    };
  }

  const last = state.lastInteractionAt ?? nowMs;
  if (nowMs - last < ROTATE_INTERVAL_MS) return state;

  return {
    ...state,
    activeIndex: (state.activeIndex + 1) % state.slides.length,
    lastInteractionAt: nowMs,
  };
}

export function updateVisibility(
  state: PromoCarouselState,
  visibilityRatio: number,
  nowMs: number,
): PromoCarouselState {
  const active = state.slides[state.activeIndex];
  const nextVisibleSince = { ...state.visibleSinceByAdId };

  if (active) {
    if (visibilityRatio >= IMPRESSION_MIN_RATIO) {
      if (nextVisibleSince[active.adId] === undefined) {
        nextVisibleSince[active.adId] = nowMs;
      }
    } else {
      delete nextVisibleSince[active.adId];
    }
  }

  return {
    ...state,
    visibilityRatio: Math.max(0, Math.min(1, visibilityRatio)),
    visibleSinceByAdId: nextVisibleSince,
  };
}

/**
 * Evaluates whether the active slide qualifies for a counted impression:
 * - visibilityRatio >= 0.5
 * - visible continuously for >= 1000ms
 * - user has seen this ad < 3 times today (UTC day)
 */
export function evaluateImpression(
  state: PromoCarouselState,
  ledger: ImpressionLedger,
  userId: string,
  nowMs: number,
): { counted: boolean; adId?: string; reason?: string; ledger: ImpressionLedger; state: PromoCarouselState } {
  const active = state.slides[state.activeIndex];
  if (!active) return { counted: false, reason: "NO_ACTIVE_SLIDE", ledger, state };
  if (state.visibilityRatio < IMPRESSION_MIN_RATIO) {
    return { counted: false, adId: active.adId, reason: "BELOW_50_PERCENT", ledger, state };
  }
  const since = state.visibleSinceByAdId[active.adId];
  if (since === undefined || nowMs - since < IMPRESSION_MIN_VISIBLE_MS) {
    return { counted: false, adId: active.adId, reason: "UNDER_1_SECOND", ledger, state };
  }
  if (isAdCapped(ledger, userId, active.adId, nowMs)) {
    return { counted: false, adId: active.adId, reason: "DAILY_CAP_REACHED", ledger, state };
  }

  const key = ledgerKey(userId, active.adId, nowMs);
  const nextLedger: ImpressionLedger = {
    counts: {
      ...ledger.counts,
      [key]: (ledger.counts[key] ?? 0) + 1,
    },
  };
  // Reset timer so holding the same slide on screen does not double-count immediately
  const nextVisibleSince = { ...state.visibleSinceByAdId };
  delete nextVisibleSince[active.adId];

  return {
    counted: true,
    adId: active.adId,
    ledger: nextLedger,
    state: {
      ...state,
      visibleSinceByAdId: nextVisibleSince,
    },
  };
}
