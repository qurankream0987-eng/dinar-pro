/**
 * The chat answer when the premium ads gate refuses (DINAR_PREMIUM_ADS_GATE): the server's refusal
 * text (nothing created, nothing charged) and, with the plan advisor on, at most once a day, the
 * cheapest active Go/Pro plan card. No pay button.
 */
import { randomUUID } from "node:crypto";
import type { marketFor } from "../lib/markets";
import { planCardForPremiumAds } from "../lib/plan-advisor";
import { PREMIUM_ADS_REFUSAL, type PremiumAdFeature } from "../lib/premium-ads-gate";
import type { ToolResult } from "./tool-registry";

type Market = Awaited<ReturnType<typeof marketFor>>;
const FEATURE_LABEL: Record<PremiumAdFeature, string> = {
  JASSIM_BIRD_CAMPAIGN: "حملات جاسم الطائر",
  GO_SELL_PAID: "«روح بِع لي» المدفوع",
};

export async function premiumAdsRefusalTurn(feature: PremiumAdFeature, tool: string, actorId: string, market: Market) {
  const planRecommendation = await planCardForPremiumAds(FEATURE_LABEL[feature], { kind: "USER", userId: actorId, market });
  const result: ToolResult = {
    kind: "SURFACE",
    surface: "ADVICE",
    resultSetId: randomUUID(),
    query: { kind: "CONVERSATION", ownerId: actorId },
    listings: [],
    advice: { kind: "CLARIFICATION_REQUIRED", scope: "CONVERSATION", ...(planRecommendation ? { planRecommendation } : {}) },
    prompt: PREMIUM_ADS_REFUSAL[feature],
  } as ToolResult;
  return { tool, version: 1, result };
}
