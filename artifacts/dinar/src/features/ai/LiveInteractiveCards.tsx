import { memo } from "react";

/**
 * G1 Security & Authority Boundary:
 *
 * Model-authored fenced code blocks (`jassim-card`, `jassim-delivery-tracker`, `jassim-go-sell`,
 * `jassim-connect-url`) are UNTRUSTED plain text and MUST NOT render interactive cards, prices,
 * delivery statuses, or commercial actions in the browser.
 *
 * All interactive cards must arrive exclusively through validated server `blocks` and canonical
 * contracts (`ComposedSurfaceView`, `SmartStoreCard`, `UniversalCards`, etc.).
 *
 * Exports are preserved for backward compatibility so surrounding assistant prose and trusted
 * blocks continue to render without interruption.
 */
export const LIVE_INTERACTIVE_CARD_LANGUAGES = [
  "jassim-card",
  "jassim-delivery-tracker",
  "jassim-go-sell",
  "jassim-connect-url",
] as const;

export type LiveInteractiveCardLanguage = (typeof LIVE_INTERACTIVE_CARD_LANGUAGES)[number];

export function isLiveInteractiveCardLanguage(lang: string): lang is LiveInteractiveCardLanguage {
  return (LIVE_INTERACTIVE_CARD_LANGUAGES as readonly string[]).includes(lang.trim().toLowerCase());
}

/**
 * Suppresses untrusted model-text interactive card payloads instead of rendering unverified UI.
 * Surrounding assistant text and trusted server `blocks` are unaffected.
 */
export const LiveInteractiveCard = memo(function LiveInteractiveCard(_props: {
  language: LiveInteractiveCardLanguage;
  code: string;
}) {
  return null;
});
