import { AsyncLocalStorage } from "node:async_hooks";
import { commerceMode } from "../lib/commerce-mode";
import { dialectStyle } from "../lib/voice-dialect";
import { CONVERSATION_CAPABILITY_REGISTRY } from "@workspace/api-zod/conversation-runtime";

export type ConversationMarket = {
  id: string;
  countryCode: string;
  currencyCode: string;
};

const MARKET_DEFAULT_DIALECT: Record<string, string> = {
  JO: "colloquial Jordanian Arabic",
  SA: "colloquial Saudi Arabic",
  KW: "colloquial Kuwaiti Arabic",
};

/** In a call the answer is heard, not read. It changes the wording only: tools, cards and checks stay the same. */
const SPOKEN_STYLE =
  "Live call: say 1-3 short warm sentences, first without numbers. No lists or links; details on screen. Do not greet again; ask only if you cannot act; say done only after a tool says so.";
/** DINAR_FAST_CALLS: the same, and it talks with the caller instead of only answering. */
const TALKING_STYLE =
  "Live call: talk like a person on the phone. React to what was just said in 1-3 short warm sentences, first one very short and without numbers. In ordinary talk you may end with one short question that moves it on; in a task ask only if you cannot act. No lists or links; details on screen. Do not greet again; say done only after a tool says so.";
const spokenTurn = new AsyncLocalStorage<boolean>();
export const isSpokenTurn = () => spokenTurn.getStore() === true;
export const withSpokenTurn = <T>(spoken: boolean, run: () => T): T => spokenTurn.run(spoken, run);

/**
 * Server-authored context shared by authenticated and guest model turns. Sent whole: model-turn
 * holds it to MAX_SERVER_CONTEXT, so facts the model must not get wrong (what is connected,
 * who may change what) come first and each capability is one compact
 * «availability authorization [MARKET]» string.
 */
export function conversationGuidance(
  market: ConversationMarket,
  marketAvailable: boolean,
  authenticated = false,
) {
  const countryCode = market.countryCode.toUpperCase();
  return {
    market: {
      id: market.id,
      countryCode,
      currencyCode: market.currencyCode,
      availability: marketAvailable ? "ACTIVE" : "INACTIVE",
      selected: true,
    },
    authentication: {
      state: authenticated ? "AUTHENTICATED" : "GUEST",
    },
    providers: {
      liveDriverLocation: "NOT_CONFIGURED",
      externalDelivery: "NOT_CONFIGURED",
      payments: commerceMode() === "CHECKOUT" ? "SIMULATION_ONLY" : "Buyer pays the seller directly, as agreed. Jassim never holds or takes that money, 0% commission. Never say payment is a test.",
      sellerPhotoVision: "DEVELOPMENT_ONLY",
      publicationImageReview: "DEVELOPMENT_ONLY_SCHEMA_PENDING",
      other: "Any courier, bank, card, wallet or third-party service not listed is NOT_CONNECTED; say so and never claim it ran.",
    },
    authority: {
      model: "SUGGESTIONS_ONLY",
      mutations: "CANONICAL_SERVER_SERVICES_ONLY",
      highImpact: "EXPLICIT_USER_CONFIRMATION_REQUIRED",
      ui: "MODEL_MUST_NOT_GENERATE_UI_OR_SURFACES",
    },
    capabilities: {
      generalConversation: "AVAILABLE",
      ...Object.fromEntries(
        Object.entries(CONVERSATION_CAPABILITY_REGISTRY).map(([id, definition]) => [
          id,
          `${definition.availability} ${definition.authorization}${definition.marketRequired ? " MARKET" : ""}`,
        ]),
      ),
    },
    ...(spokenTurn.getStore() ? { spoken: process.env.DINAR_FAST_CALLS?.trim().toLowerCase() === "true" ? TALKING_STYLE : SPOKEN_STYLE } : {}),
    locale: {
      language: "Mirror the user's current language.",
      marketDefault:
        dialectStyle(countryCode) ??
        MARKET_DEFAULT_DIALECT[countryCode] ??
        "Mirror the user's language; use Modern Standard Arabic only as a fallback.",
      identityBoundary:
        "Market locale is a response-style default only. It is not evidence of the user's nationality, identity, or preferred dialect.",
      priority: [
        "current explicit instruction",
        "recent conversation",
        "explicit stored conversation-style preference",
        "market default",
        "Modern Standard Arabic fallback",
      ],
    },
  };
}
