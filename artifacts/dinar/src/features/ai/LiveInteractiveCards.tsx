import { memo } from "react";
import { COMPOSE_EVENT } from "./AnswerCards";
import { ConnectUrlQuickCard } from "../ConnectUrlQuickCard";

/**
 * Fenced blocks in an assistant reply that the conversation renders itself.
 *
 * Card engine 1A-3: only ```jassim-connect-url``` remains. It carries no data from the model (it opens
 * the empty «connect my store» input). Product, delivery-tracking and Go-Sell cards written in model
 * text (```jassim-card```, ```jassim-delivery-tracker```, ```jassim-go-sell```) are never drawn as cards:
 * their prices and states had no server record behind them; they are shown as plain code. Real cards come from the server (the smart
 * store card of a search, the order's own tracking, the campaign builder). The server already removes
 * such blocks into plain code; this is the second gate, also for replies stored before it.
 */
export const LIVE_INTERACTIVE_CARD_LANGUAGES = ["jassim-connect-url"] as const;

export type LiveInteractiveCardLanguage = (typeof LIVE_INTERACTIVE_CARD_LANGUAGES)[number];

export function isLiveInteractiveCardLanguage(lang: string): lang is LiveInteractiveCardLanguage {
  return (LIVE_INTERACTIVE_CARD_LANGUAGES as readonly string[]).includes(lang.trim().toLowerCase());
}

/** A ```jassim-…``` block that is never drawn as a card; it is shown as plain code (its JSON is model-authored). */
export function isUntrustedCardLanguage(lang: string): boolean {
  const normalized = lang.trim().toLowerCase();
  return normalized.startsWith("jassim-") && !isLiveInteractiveCardLanguage(normalized);
}

function dispatchChatCompose(text: string): void {
  if (typeof window === "undefined" || !text.trim()) return;
  window.dispatchEvent(new CustomEvent(COMPOSE_EVENT, { detail: text.trim() }));
}

export const LiveInteractiveCard = memo(function LiveInteractiveCard({ language }: { language: LiveInteractiveCardLanguage; code?: string }) {
  if (language !== "jassim-connect-url") return null;
  return (
    <div className="my-3" data-testid="live-chat-connect-url-card">
      <ConnectUrlQuickCard onSubmitUrl={(host) => dispatchChatCompose(`اربط متجري ${host}`)} />
    </div>
  );
});
