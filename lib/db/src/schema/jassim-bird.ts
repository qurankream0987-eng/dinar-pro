import { sql } from "drizzle-orm";
import { pgTable, text, integer, timestamp, uniqueIndex, index, check, boolean, jsonb, primaryKey, foreignKey } from "drizzle-orm/pg-core";
import { markets, offers, promotionCampaigns, users } from "./index";

const created = () => timestamp("created_at", { withTimezone: true }).defaultNow().notNull();
const updated = () => timestamp("updated_at", { withTimezone: true }).defaultNow().notNull();

/**
 * Jassim Bird («جاسم الطائر», 0103): a Jassim Ads campaign format. The paid campaign itself is the
 * canonical `promotion_campaigns` row (sandbox wallet, same lifecycle); this row holds what only a
 * Bird campaign has: the challenge rules (versioned), the reward and its inventory, and the run
 * window. A draft lives here before it is paid (campaign_id NULL); approval links it to the paid row.
 */
export const birdCampaigns = pgTable(
  "bird_campaigns",
  {
    id: text("id").primaryKey(),
    sellerId: text("seller_id").notNull().references(() => users.id),
    marketId: text("market_id").notNull().references(() => markets.id),
    listingId: text("listing_id").notNull().references(() => offers.id),
    campaignId: text("campaign_id").references(() => promotionCampaigns.id),
    conversationId: text("conversation_id"),
    status: text("status").default("DRAFT").notNull(),
    mechanic: text("mechanic").default("SINGLE_QUESTION").notNull(),
    /** Server-only challenge rules (questions, accepted answers, hints). Never sent to a player. */
    rules: jsonb("rules").default(sql`'{}'::jsonb`).notNull(),
    rulesVersion: integer("rules_version").default(1).notNull(),
    rewardKind: text("reward_kind"),
    rewardLabel: text("reward_label"),
    rewardValueMinor: integer("reward_value_minor"),
    rewardCurrency: text("reward_currency"),
    inventoryTotal: integer("inventory_total"),
    unlimited: boolean("unlimited").default(false).notNull(),
    issuedCount: integer("issued_count").default(0).notNull(),
    maxAttempts: integer("max_attempts").default(1).notNull(),
    durationMinutes: integer("duration_minutes").default(4320).notNull(),
    priceMinor: integer("price_minor"),
    priceCurrency: text("price_currency"),
    pricingVersion: integer("pricing_version"),
    priceBreakdown: jsonb("price_breakdown"),
    startsAt: timestamp("starts_at", { withTimezone: true }),
    endsAt: timestamp("ends_at", { withTimezone: true }),
    pausedAt: timestamp("paused_at", { withTimezone: true }),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    // 0109: backs the composite key that ties a reward to its campaign's merchant.
    uniqueIndex("bird_campaigns_id_seller_unique").on(t.id, t.sellerId),
    uniqueIndex("bird_campaigns_campaign_unique").on(t.campaignId).where(sql`${t.campaignId} IS NOT NULL`),
    index("bird_campaigns_serving_idx").on(t.marketId, t.status, t.endsAt),
    index("bird_campaigns_seller_idx").on(t.sellerId, t.createdAt),
    index("bird_campaigns_conversation_idx").on(t.conversationId, t.updatedAt).where(sql`${t.conversationId} IS NOT NULL`),
    check("bird_campaigns_status_valid", sql`${t.status} IN ('DRAFT', 'ACTIVE', 'PAUSED', 'EXHAUSTED', 'ENDED', 'CANCELLED')`),
    check("bird_campaigns_mechanic_valid", sql`${t.mechanic} IN ('SINGLE_QUESTION', 'FIRST_N', 'MULTI_QUESTION', 'MULTI_STAGE', 'EVERYONE_WINS', 'KEYWORD', 'PRODUCT_DISCOVERY')`),
    check("bird_campaigns_reward_kind_valid", sql`${t.rewardKind} IS NULL OR ${t.rewardKind} IN ('COUPON', 'PHYSICAL', 'CASH', 'DIGITAL')`),
    // 0106: a cash prize carries its amount and currency; NULL no longer passes the comparison.
    check(
      "bird_campaigns_cash_value_valid",
      sql`${t.rewardKind} IS DISTINCT FROM 'CASH' OR (${t.rewardValueMinor} IS NOT NULL AND ${t.rewardCurrency} IS NOT NULL AND ${t.rewardValueMinor} > 0 AND ${t.rewardCurrency} ~ '^[A-Z]{3}$')`,
    ),
    check("bird_campaigns_inventory_valid", sql`${t.inventoryTotal} IS NULL OR ${t.inventoryTotal} BETWEEN 1 AND 100000`),
    check("bird_campaigns_issued_valid", sql`${t.issuedCount} >= 0 AND (${t.unlimited} OR ${t.inventoryTotal} IS NULL OR ${t.issuedCount} <= ${t.inventoryTotal})`),
    check("bird_campaigns_unlimited_valid", sql`NOT ${t.unlimited} OR (${t.mechanic} = 'EVERYONE_WINS' AND ${t.rewardKind} IS NOT NULL AND ${t.rewardKind} IN ('COUPON', 'DIGITAL') AND ${t.inventoryTotal} IS NULL)`),
    check("bird_campaigns_attempts_valid", sql`${t.maxAttempts} BETWEEN 1 AND 5`),
    check("bird_campaigns_duration_valid", sql`${t.durationMinutes} BETWEEN 60 AND 43200`),
    check("bird_campaigns_rules_version_valid", sql`${t.rulesVersion} >= 1`),
    check(
      "bird_campaigns_live_paid",
      sql`${t.status} IN ('DRAFT', 'CANCELLED') OR (${t.campaignId} IS NOT NULL AND ${t.startsAt} IS NOT NULL AND ${t.endsAt} IS NOT NULL AND ${t.endsAt} > ${t.startsAt} AND ${t.priceMinor} IS NOT NULL AND ${t.priceMinor} > 0 AND ${t.rewardKind} IS NOT NULL AND (${t.unlimited} OR ${t.inventoryTotal} IS NOT NULL))`,
    ),
  ],
);

/**
 * One appearance of the bird for one signed-in user. AUTO exposures carry the global 3-hour
 * automatic-display cooldown (from `ended_at`); MANUAL ones (the user asked Jassim for campaigns)
 * neither bypass nor reset it. At most one AUTO exposure is open per user at a time.
 */
export const birdExposures = pgTable(
  "bird_exposures",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id),
    birdCampaignId: text("bird_campaign_id").notNull().references(() => birdCampaigns.id),
    mode: text("mode").notNull(),
    shownAt: timestamp("shown_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    endReason: text("end_reason"),
    rulesVersion: integer("rules_version").notNull(),
  },
  (t) => [
    uniqueIndex("bird_exposures_one_open_auto").on(t.userId).where(sql`${t.endedAt} IS NULL AND ${t.mode} = 'AUTO'`),
    index("bird_exposures_user_idx").on(t.userId, t.mode, t.endedAt),
    index("bird_exposures_campaign_idx").on(t.birdCampaignId, t.shownAt),
    check("bird_exposures_mode_valid", sql`${t.mode} IN ('AUTO', 'MANUAL')`),
    check("bird_exposures_window_valid", sql`${t.expiresAt} > ${t.shownAt}`),
    check("bird_exposures_end_valid", sql`(${t.endedAt} IS NULL) = (${t.endReason} IS NULL)`),
    check(
      "bird_exposures_end_reason_valid",
      sql`${t.endReason} IS NULL OR ${t.endReason} IN ('WRONG_ANSWER', 'WON', 'DISMISSED', 'EXPIRED', 'STAGE_COMPLETE', 'SOLD_OUT', 'NO_ATTEMPTS', 'CAMPAIGN_ENDED', 'ACCOUNT_DELETED')`,
    ),
  ],
);

/** A user's progress in one campaign: attempts used, the stage reached, and the outcome. */
export const birdParticipations = pgTable(
  "bird_participations",
  {
    birdCampaignId: text("bird_campaign_id").notNull().references(() => birdCampaigns.id),
    userId: text("user_id").notNull().references(() => users.id),
    attemptsUsed: integer("attempts_used").default(0).notNull(),
    stage: integer("stage").default(0).notNull(),
    status: text("status").default("PLAYING").notNull(),
    createdAt: created(),
    updatedAt: updated(),
  },
  (t) => [
    primaryKey({ columns: [t.birdCampaignId, t.userId] }),
    check("bird_participations_status_valid", sql`${t.status} IN ('PLAYING', 'WON', 'OUT_OF_ATTEMPTS', 'SOLD_OUT')`),
    check("bird_participations_counts_valid", sql`${t.attemptsUsed} >= 0 AND ${t.stage} >= 0`),
  ],
);

/** Append-only answers, validated on the server against the rules version the exposure showed. */
export const birdAttempts = pgTable(
  "bird_attempts",
  {
    id: text("id").primaryKey(),
    birdCampaignId: text("bird_campaign_id").notNull().references(() => birdCampaigns.id),
    userId: text("user_id").notNull().references(() => users.id),
    exposureId: text("exposure_id").notNull().references(() => birdExposures.id),
    stage: integer("stage").notNull(),
    answerText: text("answer_text").notNull(),
    correct: boolean("correct").notNull(),
    outcome: text("outcome").notNull(),
    rulesVersion: integer("rules_version").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    rewardId: text("reward_id"),
    createdAt: created(),
  },
  (t) => [
    uniqueIndex("bird_attempts_idempotency_unique").on(t.userId, t.idempotencyKey),
    index("bird_attempts_campaign_idx").on(t.birdCampaignId, t.createdAt),
    check("bird_attempts_answer_valid", sql`char_length(${t.answerText}) <= 200`),
    check("bird_attempts_outcome_valid", sql`${t.outcome} IN ('WRONG', 'NEXT_QUESTION', 'STAGE_COMPLETE', 'WON', 'SOLD_OUT')`),
    // 0109: the outcome matches the answer and the reward; the reward exists.
    check("bird_attempts_result_valid", sql`(${t.outcome} = 'WRONG') = (NOT ${t.correct}) AND (${t.outcome} = 'WON') = (${t.rewardId} IS NOT NULL)`),
    foreignKey({ name: "bird_attempts_reward_fk", columns: [t.rewardId], foreignColumns: [birdRewards.id] }),
    // 0110: the reward is this attempt's own campaign's and player's.
    foreignKey({ name: "bird_attempts_reward_owner_fk", columns: [t.rewardId, t.birdCampaignId, t.userId], foreignColumns: [birdRewards.id, birdRewards.birdCampaignId, birdRewards.userId] }),
  ],
);

/**
 * A reward issued to one winner. The QR token and the short fallback code are stored only as
 * hashes; both are derived on the server from a keyed hash so the Reward Pass can be shown again.
 * Redemption happens once, by the campaign's own merchant.
 */
export const birdRewards = pgTable(
  "bird_rewards",
  {
    id: text("id").primaryKey(),
    birdCampaignId: text("bird_campaign_id").notNull().references(() => birdCampaigns.id),
    userId: text("user_id").notNull().references(() => users.id),
    sellerId: text("seller_id").notNull().references(() => users.id),
    kind: text("kind").notNull(),
    label: text("label").notNull(),
    valueMinor: integer("value_minor"),
    currency: text("currency"),
    status: text("status").default("ISSUED").notNull(),
    tokenHash: text("token_hash").notNull(),
    codeHash: text("code_hash").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true }),
    redeemedBy: text("redeemed_by").references(() => users.id),
    cashState: text("cash_state").default("NONE").notNull(),
    cashUserConfirmedAt: timestamp("cash_user_confirmed_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("bird_rewards_token_unique").on(t.tokenHash),
    uniqueIndex("bird_rewards_code_unique").on(t.codeHash),
    uniqueIndex("bird_rewards_winner_unique").on(t.birdCampaignId, t.userId),
    index("bird_rewards_user_idx").on(t.userId, t.issuedAt),
    check("bird_rewards_kind_valid", sql`${t.kind} IN ('COUPON', 'PHYSICAL', 'CASH', 'DIGITAL')`),
    check("bird_rewards_status_valid", sql`${t.status} IN ('RESERVED', 'ISSUED', 'REDEEMED', 'EXPIRED', 'CANCELLED')`),
    check("bird_rewards_redeemed_valid", sql`(${t.status} = 'REDEEMED') = (${t.redeemedAt} IS NOT NULL AND ${t.redeemedBy} IS NOT NULL)`),
    check("bird_rewards_cash_state_valid", sql`${t.cashState} IN ('NONE', 'MERCHANT_MARKED_PAID', 'USER_CONFIRMED', 'PROVIDER_VERIFIED')`),
    check("bird_rewards_cash_only", sql`${t.kind} = 'CASH' OR ${t.cashState} = 'NONE'`),
    // 0109: outside PROVIDER_VERIFIED (which nothing writes yet; the provider path will bring its own
    // time and check), the winner's confirmation time exists exactly in USER_CONFIRMED. The merchant is the campaign's.
    check("bird_rewards_cash_confirmed_valid", sql`${t.cashState} = 'PROVIDER_VERIFIED' OR (${t.cashState} = 'USER_CONFIRMED') = (${t.cashUserConfirmedAt} IS NOT NULL)`),
    uniqueIndex("bird_rewards_contact_key_unique").on(t.id, t.birdCampaignId, t.sellerId, t.userId),
    uniqueIndex("bird_rewards_owner_key_unique").on(t.id, t.birdCampaignId, t.userId),
    foreignKey({ name: "bird_rewards_campaign_seller_fk", columns: [t.birdCampaignId, t.sellerId], foreignColumns: [birdCampaigns.id, birdCampaigns.sellerId] }),
    // 0107: a cash reward carries its amount and currency, as its campaign must (0106).
    check(
      "bird_rewards_cash_value_valid",
      sql`${t.kind} IS DISTINCT FROM 'CASH' OR (${t.valueMinor} IS NOT NULL AND ${t.currency} IS NOT NULL AND ${t.valueMinor} > 0 AND ${t.currency} ~ '^[A-Z]{3}$')`,
    ),
  ],
);

/** Idempotent analytics and audit events, impression through redemption. Viewers are keyed, not named. */
export const birdEvents = pgTable(
  "bird_events",
  {
    id: text("id").primaryKey(),
    birdCampaignId: text("bird_campaign_id").references(() => birdCampaigns.id),
    eventType: text("event_type").notNull(),
    viewerKey: text("viewer_key"),
    actorId: text("actor_id").references(() => users.id),
    dedupKey: text("dedup_key").notNull(),
    metadata: jsonb("metadata").default(sql`'{}'::jsonb`).notNull(),
    trafficClass: text("traffic_class").default("TEST").notNull(),
    createdAt: created(),
  },
  (t) => [
    uniqueIndex("bird_events_dedup_unique").on(t.dedupKey),
    index("bird_events_campaign_type_idx").on(t.birdCampaignId, t.eventType),
    index("bird_events_actor_idx").on(t.actorId, t.eventType, t.createdAt),
    check("bird_events_traffic_valid", sql`${t.trafficClass} IN ('LIVE', 'TEST')`),
  ],
);

/**
 * A winner's phone number, shared with that campaign's advertiser only (0104, owner decision
 * 2026-12-16 11:25). Opt-in per reward: the winner types it and agrees on the reward card. Only the
 * campaign's own merchant reads it (never staff, never another merchant). It is erased when the
 * winner withdraws it, when the reward is redeemed, and when it expires.
 */
export const birdRewardContacts = pgTable(
  "bird_reward_contacts",
  {
    rewardId: text("reward_id").primaryKey().references(() => birdRewards.id),
    birdCampaignId: text("bird_campaign_id").notNull().references(() => birdCampaigns.id),
    sellerId: text("seller_id").notNull().references(() => users.id),
    userId: text("user_id").notNull().references(() => users.id),
    phone: text("phone"),
    consentVersion: integer("consent_version").notNull(),
    sharedAt: timestamp("shared_at", { withTimezone: true }).notNull(),
    erasedAt: timestamp("erased_at", { withTimezone: true }),
    eraseReason: text("erase_reason"),
  },
  (t) => [
    index("bird_reward_contacts_seller_idx").on(t.sellerId, t.birdCampaignId, t.sharedAt),
    check("bird_reward_contacts_erased_valid", sql`(${t.phone} IS NULL) = (${t.erasedAt} IS NOT NULL AND ${t.eraseReason} IS NOT NULL)`),
    check("bird_reward_contacts_reason_valid", sql`${t.eraseReason} IS NULL OR ${t.eraseReason} IN ('WITHDRAWN', 'REDEEMED', 'EXPIRED', 'ACCOUNT_DELETED')`),
    // 0109: the contact names the reward's own campaign, merchant and winner.
    foreignKey({
      name: "bird_reward_contacts_reward_fk",
      columns: [t.rewardId, t.birdCampaignId, t.sellerId, t.userId],
      foreignColumns: [birdRewards.id, birdRewards.birdCampaignId, birdRewards.sellerId, birdRewards.userId],
    }),
  ],
);
