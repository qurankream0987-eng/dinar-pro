/**
 * 0114 (2026-12-19): listing views, requests for quotes (RFQ) and the services request board.
 * Additive only: four new tables, no change to an existing row.
 */
import { sql } from "drizzle-orm";
import { pgTable, text, integer, boolean, timestamp, date, uniqueIndex, index, check, primaryKey, doublePrecision, bigint, jsonb, smallint } from "drizzle-orm/pg-core";
import { markets, offers, users } from "./index";

/**
 * One row per listing, day and viewer. The viewer is a salted hash of the account (or, for a
 * guest, of the address), never the account id itself; the owner's own views are not recorded.
 */
export const listingViewDays = pgTable(
  "listing_view_days",
  {
    listingId: text("listing_id").notNull().references(() => offers.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(),
    viewerKey: text("viewer_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.listingId, t.day, t.viewerKey] }),
    index("listing_view_days_listing_day_idx").on(t.listingId, t.day),
    check("listing_view_days_viewer_key_valid", sql`char_length(${t.viewerKey}) BETWEEN 16 AND 64`),
  ],
);

/** A buyer's request for quotes, sent to at most five sellers. */
export const rfqs = pgTable(
  "rfqs",
  {
    id: text("id").primaryKey(),
    buyerId: text("buyer_id").notNull().references(() => users.id),
    marketId: text("market_id").notNull().references(() => markets.id),
    title: text("title").notNull(),
    details: text("details").notNull(),
    quantity: integer("quantity").notNull(),
    status: text("status").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("rfqs_buyer_idx").on(t.buyerId, t.createdAt),
    check("rfqs_status_valid", sql`${t.status} IN ('OPEN', 'CLOSED')`),
    check("rfqs_quantity_valid", sql`${t.quantity} BETWEEN 1 AND 100000`),
    check("rfqs_text_valid", sql`char_length(${t.title}) BETWEEN 3 AND 120 AND char_length(${t.details}) BETWEEN 1 AND 2000`),
  ],
);

/** One seller's copy of an RFQ and their single quote (or decline). */
export const rfqRecipients = pgTable(
  "rfq_recipients",
  {
    id: text("id").primaryKey(),
    rfqId: text("rfq_id").notNull().references(() => rfqs.id),
    sellerId: text("seller_id").notNull().references(() => users.id),
    listingId: text("listing_id").references(() => offers.id),
    status: text("status").notNull(),
    currencyCode: text("currency_code").notNull(),
    minorUnitScale: integer("minor_unit_scale").notNull(),
    quoteUnitPriceMinor: integer("quote_unit_price_minor"),
    quoteQuantity: integer("quote_quantity"),
    quoteNote: text("quote_note"),
    quoteValidUntil: timestamp("quote_valid_until", { withTimezone: true }),
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("rfq_recipients_one_per_seller").on(t.rfqId, t.sellerId),
    index("rfq_recipients_seller_idx").on(t.sellerId, t.createdAt),
    check("rfq_recipients_status_valid", sql`${t.status} IN ('PENDING', 'QUOTED', 'DECLINED')`),
    check(
      "rfq_recipients_quote_consistent",
      sql`(${t.status} = 'QUOTED') = (${t.quoteUnitPriceMinor} IS NOT NULL AND ${t.quoteUnitPriceMinor} >= 1 AND ${t.quoteQuantity} IS NOT NULL AND ${t.quoteQuantity} >= 1)`,
    ),
    check("rfq_recipients_responded_consistent", sql`(${t.status} = 'PENDING') = (${t.respondedAt} IS NULL)`),
    check("rfq_recipients_note_valid", sql`${t.quoteNote} IS NULL OR char_length(${t.quoteNote}) <= 500`),
  ],
);

/** A service request on the market's board («أحتاج سباك في خلدا»). */
export const serviceRequests = pgTable(
  "service_requests",
  {
    id: text("id").primaryKey(),
    requesterId: text("requester_id").notNull().references(() => users.id),
    marketId: text("market_id").notNull().references(() => markets.id),
    categoryId: text("category_id").notNull(),
    title: text("title").notNull(),
    details: text("details").notNull(),
    city: text("city"),
    area: text("area"),
    currencyCode: text("currency_code").notNull(),
    minorUnitScale: integer("minor_unit_scale").notNull(),
    budgetMinor: integer("budget_minor"),
    status: text("status").notNull(),
    /** The provider the requester chose; choosing closes the request. */
    selectedProviderId: text("selected_provider_id").references(() => users.id),
    /** Set only when the requester explicitly shares their phone with the chosen provider. */
    contactSharedAt: timestamp("contact_shared_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check("service_requests_selection_consistent", sql`${t.selectedProviderId} IS NULL OR ${t.status} = 'CLOSED'`),
    check("service_requests_contact_needs_selection", sql`${t.contactSharedAt} IS NULL OR ${t.selectedProviderId} IS NOT NULL`),
    index("service_requests_board_idx").on(t.marketId, t.status, t.createdAt),
    index("service_requests_requester_idx").on(t.requesterId, t.createdAt),
    check("service_requests_status_valid", sql`${t.status} IN ('OPEN', 'CLOSED')`),
    check("service_requests_budget_valid", sql`${t.budgetMinor} IS NULL OR ${t.budgetMinor} >= 1`),
    check("service_requests_text_valid", sql`char_length(${t.title}) BETWEEN 3 AND 120 AND char_length(${t.details}) BETWEEN 1 AND 2000`),
  ],
);

/** A provider's single response to a service request; seen only by the requester and the provider. */
export const serviceRequestResponses = pgTable(
  "service_request_responses",
  {
    id: text("id").primaryKey(),
    requestId: text("request_id").notNull().references(() => serviceRequests.id),
    providerId: text("provider_id").notNull().references(() => users.id),
    message: text("message").notNull(),
    priceMinor: integer("price_minor"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("service_request_responses_one_per_provider").on(t.requestId, t.providerId),
    index("service_request_responses_provider_idx").on(t.providerId, t.createdAt),
    check("service_request_responses_message_valid", sql`char_length(${t.message}) BETWEEN 1 AND 1000`),
    check("service_request_responses_price_valid", sql`${t.priceMinor} IS NULL OR ${t.priceMinor} >= 1`),
  ],
);

/**
 * 0115 (2026-12-20): one stored embedding per listing for the semantic search stage, which only
 * reorders what the lexical search admitted. `source_hash` is the SHA-256 of the embedded text and
 * model, so an edited listing or a changed model is re-embedded instead of served stale.
 */
export const listingEmbeddings = pgTable(
  "listing_embeddings",
  {
    listingId: text("listing_id").primaryKey().references(() => offers.id, { onDelete: "cascade" }),
    marketId: text("market_id").notNull(),
    model: text("model").notNull(),
    dimensions: integer("dimensions").notNull(),
    embedding: doublePrecision("embedding").array().notNull(),
    sourceHash: text("source_hash").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("listing_embeddings_market_idx").on(t.marketId),
    check("listing_embeddings_dimensions_valid", sql`${t.dimensions} BETWEEN 16 AND 4096`),
    check("listing_embeddings_vector_valid", sql`cardinality(${t.embedding}) = ${t.dimensions}`),
    check("listing_embeddings_source_hash_valid", sql`char_length(${t.sourceHash}) = 64`),
  ],
);

/** Durable daily embeddings usage (migration 0116): counts only, one row per UTC day, endpoint and model. */
export const embeddingUsageDaily = pgTable(
  "embedding_usage_daily",
  {
    day: date("day").notNull(),
    endpoint: text("endpoint").notNull(),
    model: text("model").notNull(),
    calls: integer("calls").default(0).notNull(),
    texts: integer("texts").default(0).notNull(),
    inputTokens: bigint("input_tokens", { mode: "number" }).default(0).notNull(),
    estimatedCostMicros: bigint("estimated_cost_micros", { mode: "number" }),
    limitedCalls: integer("limited_calls").default(0).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ name: "embedding_usage_daily_pk", columns: [t.day, t.endpoint, t.model] }),
    check(
      "embedding_usage_daily_counts_valid",
      sql`${t.calls} >= 0 AND ${t.texts} >= 0 AND ${t.inputTokens} >= 0 AND ${t.limitedCalls} >= 0 AND (${t.estimatedCostMicros} IS NULL OR ${t.estimatedCostMicros} >= 0)`,
    ),
  ],
);

/** Per-account daily use of the paid extras (migration 0128): numbers only, never any text. */
export const accountMediaUsageDaily = pgTable(
  "account_media_usage_daily",
  {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    kind: text("kind").notNull(),
    units: integer("units").default(0).notNull(),
    /** How many of them came from a paid extra, not from the plan (migration 0129). */
    extraUnits: integer("extra_units").default(0).notNull(),
    estimatedCostMicros: bigint("estimated_cost_micros", { mode: "number" }).default(0).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ name: "account_media_usage_daily_pk", columns: [t.userId, t.day, t.kind] }),
    index("account_media_usage_daily_day_idx").on(t.day),
    check("account_media_usage_daily_kind_valid", sql`${t.kind} IN ('CALL_SECONDS','VOICE_MESSAGES','READ_ALOUD_CHARS','WEB_SEARCHES','LISTINGS')`),
    check("account_media_usage_daily_extra_valid", sql`${t.extraUnits} >= 0 AND ${t.extraUnits} <= ${t.units}`),
    check("account_media_usage_daily_counts_valid", sql`${t.units} >= 0 AND ${t.estimatedCostMicros} >= 0`),
  ],
);

/** The voice an account chose (migration 0130; keys in the server's lib/voices.ts). */
export const accountVoicePreferences = pgTable(
  "account_voice_preferences",
  {
    userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
    voice: text("voice").notNull(),
    autoAdapt: boolean("auto_adapt").default(true).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [check("account_voice_preferences_voice_valid", sql`${t.voice} ~ '^[A-Z0-9_]{2,20}$'`)],
);

/** One-time purchases on top of a plan (migration 0129). A row gives nothing until it is PAID. */
export const accountExtraPurchases = pgTable(
  "account_extra_purchases",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    marketId: text("market_id").notNull().references(() => markets.id),
    product: text("product").notNull(),
    priceMinor: integer("price_minor").notNull(),
    currencyCode: text("currency_code").notNull(),
    minorUnitScale: integer("minor_unit_scale").notNull(),
    status: text("status").default("PENDING").notNull(),
    providerKey: text("provider_key").notNull(),
    providerCheckoutId: text("provider_checkout_id"),
    paidAt: timestamp("paid_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("account_extra_purchases_user_idx").on(t.userId, t.product, t.status),
    check("account_extra_purchases_product_valid", sql`${t.product} IN ('VOICE_TOPUP','EXTRA_LISTINGS','SALES_STORE_WEEK','SALES_STORE_MONTH')`),
    check("account_extra_purchases_status_valid", sql`${t.status} IN ('PENDING','PAID','REFUNDED','DISPUTED')`),
    check("account_extra_purchases_price_valid", sql`${t.priceMinor} > 0 AND ${t.minorUnitScale} BETWEEN 0 AND 3`),
  ],
);

/** What a paid purchase still gives, per kind, until it expires. */
export const accountExtraGrants = pgTable(
  "account_extra_grants",
  {
    purchaseId: text("purchase_id").notNull().references(() => accountExtraPurchases.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    units: integer("units").notNull(),
    used: integer("used").default(0).notNull(),
    validUntil: timestamp("valid_until", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ name: "account_extra_grants_pk", columns: [t.purchaseId, t.kind] }),
    index("account_extra_grants_user_idx").on(t.userId, t.kind, t.validUntil),
    check("account_extra_grants_kind_valid", sql`${t.kind} IN ('CALL_SECONDS','VOICE_MESSAGES','READ_ALOUD_CHARS','WEB_SEARCHES','LISTINGS')`),
    check("account_extra_grants_counts_valid", sql`${t.units} >= 0 AND ${t.used} >= 0 AND ${t.used} <= ${t.units}`),
  ],
);

/** Direct orders (0134): details an account chose to keep for its next order, and a seller's standing choice to accept automatically. */
export const accountOrderPreferences = pgTable(
  "account_order_preferences",
  {
    userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
    city: text("city"),
    area: text("area"),
    details: text("details"),
    phone: text("phone"),
    paymentMethod: text("payment_method"),
    buyerSavedAt: timestamp("buyer_saved_at", { withTimezone: true }),
    autoAccept: boolean("auto_accept").default(false).notNull(),
    autoAcceptAt: timestamp("auto_accept_at", { withTimezone: true }),
    /** 0146: a store's fixed driver (driver_profiles.id) and hours, minutes of the market day; suggested first then. */
    fixedDriverId: text("fixed_driver_id"),
    fixedFrom: smallint("fixed_from"),
    fixedTo: smallint("fixed_to"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check("account_order_preferences_method_valid", sql`${t.paymentMethod} IS NULL OR ${t.paymentMethod} IN ('CASH_IN_PERSON','CLIQ')`),
    check("account_order_preferences_fixed_hours_valid", sql`${t.fixedDriverId} IS NULL OR (${t.fixedFrom} BETWEEN 0 AND 1439 AND ${t.fixedTo} BETWEEN 0 AND 1439 AND ${t.fixedFrom} <> ${t.fixedTo})`),
  ],
);

/** «جاسم ادفع» (0133): the provider's reference to the one card an account saved; never a card number. Without a payment method the saving was not finished. */
export const accountSavedCards = pgTable(
  "account_saved_cards",
  {
    userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
    providerKey: text("provider_key").notNull(),
    setupCheckoutId: text("setup_checkout_id").notNull(),
    memberId: text("member_id"),
    paymentMethodId: text("payment_method_id"),
    brand: text("brand"),
    last4: text("last4"),
    savedAt: timestamp("saved_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check("account_saved_cards_complete", sql`(${t.paymentMethodId} IS NULL) = (${t.memberId} IS NULL) AND (${t.paymentMethodId} IS NULL) = (${t.savedAt} IS NULL)`),
    check("account_saved_cards_last4_valid", sql`${t.last4} IS NULL OR ${t.last4} ~ '^[0-9]{4}$'`),
  ],
);

/** One row per checkout charged to a saved card, written before the provider is asked, so a purchase is never charged twice. */
export const accountCardCharges = pgTable(
  "account_card_charges",
  {
    checkoutId: text("checkout_id").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    providerKey: text("provider_key").notNull(),
    paymentMethodId: text("payment_method_id").notNull(),
    paymentId: text("payment_id"),
    metadata: jsonb("metadata").$type<Record<string, string>>().notNull(),
    state: text("state").default("SENT").notNull(),
    attempt: integer("attempt").default(1).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("account_card_charges_payment_idx").on(t.paymentId),
    index("account_card_charges_user_idx").on(t.userId),
    check("account_card_charges_state_valid", sql`${t.state} IN ('SENT','DECLINED')`),
  ],
);

/** The one place an account chose to save, about 1 km precise, no history (migration 0132, lib/my-place.ts). */
export const accountPlaces = pgTable(
  "account_places",
  {
    userId: text("user_id").primaryKey().references(() => users.id, { onDelete: "cascade" }),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
    area: text("area").default("").notNull(),
    city: text("city").default("").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [check("account_places_point_valid", sql`${t.lat} BETWEEN -90 AND 90 AND ${t.lng} BETWEEN -180 AND 180`)],
);

/**
 * Learned search rewrites (migration 0140, DINAR_SEARCH_REWRITES_DB): what the model once restated for a
 * request that found nothing, and that then found listings, kept per market so it is not asked again after a
 * deploy or on another replica. The key is the normalized request words only (no figures, at most 80
 * characters, no account); a row older than seven days is not used.
 */
export const searchRewrites = pgTable(
  "search_rewrites",
  {
    marketId: text("market_id").notNull(),
    messageKey: text("message_key").notNull(),
    rewrite: text("rewrite").notNull(),
    hits: integer("hits").default(0).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    primaryKey({ name: "search_rewrites_pk", columns: [t.marketId, t.messageKey] }),
    index("search_rewrites_updated_idx").on(t.updatedAt),
    check("search_rewrites_lengths_valid", sql`char_length(${t.messageKey}) BETWEEN 1 AND 200 AND char_length(${t.rewrite}) BETWEEN 1 AND 160 AND ${t.hits} >= 0`),
  ],
);
