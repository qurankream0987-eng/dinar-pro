/**
 * Intent Router v2 — shared types (new standalone layer in src/v2-lab/intent/).
 * Never modifies existing app code; wraps existing deterministic functions via import only.
 */

export type RouterV2Intent =
  | "SEARCH"
  | "SELL_DRAFT"
  | "EDIT_LISTING"
  | "PROMOTE_AD"
  | "CANCEL_DRAFT"
  | "ASK_PRICE"
  | "DEAL"
  | "GREETING"
  | "PLAN_QUESTION"
  | "CART"
  | "CHECKOUT"
  | "AUTH"
  | "ORDER_STATUS"
  | "POLICY"
  | "RECOMMENDATION"
  | "BACK"
  | "FOLLOWUP_REF"
  | "UNKNOWN";

export interface RouterV2Context {
  /** Previous turn's resolved intent, used for multi-turn follow-ups. */
  previousIntent?: RouterV2Intent;
  /** True when the user currently has an unpublished listing draft. */
  hasActiveDraft?: boolean;
  /** True when the user is inside an active buyer/seller negotiation or deal thread. */
  hasActiveNegotiation?: boolean;
  /** True when the user is inside an active Jassim Ads campaign draft/approval flow. */
  hasActiveAdFlow?: boolean;
  /** True when a search result list is currently visible to reference by ordinal/relative word. */
  hasVisibleResults?: boolean;
}

export interface RouterV2Decision {
  /** Final resolved intent after v2 corrections. */
  intent: RouterV2Intent;
  /** What the existing app functions alone produced before v2 corrections. */
  baseIntent: RouterV2Intent;
  /** True if v2 corrected or filled in an UNKNOWN/colliding base intent. */
  corrected: boolean;
  /** Identifier of the v2 rule that fired, if any. */
  correctionRule?: string;
  /** Function or rule source label. */
  source: string;
  /** Extracted numeric price (e.g., "450 ألف دينار" -> 450000). */
  price?: number;
  /** Extracted city name when present. */
  city?: string;
  /** Extracted ad duration in days when present. */
  durationDays?: number;
  /** Raw signals emitted by existing app functions. */
  rawSignals: string[];
}
