/**
 * Jassim Bird campaigns are canonical `promotion_campaigns` rows (payment, ledger, audit) with no
 * placement rows. The placement campaign readers («حملاتي», details, stop and restore) list only
 * placement campaigns; Bird campaigns have their own card and lifecycle (lib/ads/jassim-bird.ts).
 */
import { sql } from "drizzle-orm";
import { birdCampaigns, promotionCampaigns } from "@workspace/db";

export const notBirdCampaign = () =>
  sql`not exists (select 1 from ${birdCampaigns} where ${birdCampaigns.campaignId} = ${promotionCampaigns.id})`;
