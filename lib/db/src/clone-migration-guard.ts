import { X509Certificate } from "node:crypto";
import { checkServerIdentity, type ConnectionOptions } from "node:tls";

const CLONE_MODE = "railway-clone";
const ACKNOWLEDGEMENT = "I_CONFIRM_RAILWAY_CLONE_ONLY";
const EXPECTED_BASELINE_MIGRATIONS = 28;

/**
 * The migrations a clone at the 28-entry baseline will receive, each reviewed for a populated
 * database and pinned by tag and SHA-256. Adding or editing a migration fails the rehearsal until
 * it is reviewed and appended here.
 */
export const REVIEWED_PENDING_MIGRATIONS: ReadonlyArray<{ tag: string; sha256: string }> = [
  { tag: "0028_fashion_search_attributes", sha256: "7509c80c243ba5dbdff45b815d26ba6db71bdcba211becfe2ea585092b6154fe" },
  { tag: "0029_soft_radioactive_man", sha256: "66c8bd410bffe867deb0d1af6f021013e9511f0202b9d774940057d4c3eb4f29" },
  // Corrected 2026-10-24 before any persistent database applied it: STARTING_FROM and QUOTE_REQUIRED
  // become OPEN_TO_OFFERS with data.priceRepresentation instead of losing their meaning.
  { tag: "0030_swift_living_mummy", sha256: "581225f625b613ef3fb8c2193ca2a5114d0b1076040bf267292b8206fa1c09d8" },
  { tag: "0031_negotiation_events_append_only", sha256: "093c083143c8f28bfef21607611f4a4ea272487132c4f6e16545659612b87be8" },
  { tag: "0032_wave63_delivery_progress", sha256: "a3d15757a0feca5f4c331f97cf404bc1f4c323de6439b112da86be0f7ff64a2c" },
  { tag: "0033_courier_fare_assignment_history", sha256: "6ae01af6fb456baaea43ac3213e36ba8a8a7856f9edfb28b96f705cfbd87e73e" },
  { tag: "0034_tutorial_learning_history", sha256: "c837c47336cd426668742d788469162263b72636b44e8ead8316cf57da3505ac" },
  { tag: "0035_ai_usage_allowances", sha256: "f9b2dca03b02a34c8f5f174d691bcea6162fdf48ce052ed7e02c82907fb3943d" },
  { tag: "0036_marketplace_inquiries", sha256: "9e7d22add1877e972f9d37de2742a1c1d50f1aa59cd6e1c6aed7df3df69300d7" },
  // Additive tables, indexes and append-only triggers; two CHECK constraints are only widened.
  { tag: "0037_pre_integration_closure", sha256: "d5459950c67a575b7a82eaae8e71d7d8d3ed37ecf0d5e6c423d61631307f9ea5" },
  // One nullable column and its foreign key; no existing row changes.
  { tag: "0038_ai_model_price_entry", sha256: "544c0349205974e6594b958c5c4459fbd4f8ce1b3c7f1bc05314187c33ecf776" },
  // Two nullable price columns and two zero-default counters on 0037 tables; no existing row changes.
  { tag: "0039_ai_cache_write_costs", sha256: "724d67853374cafc7263933a4b51f1ff1d45560549488dc39fe22a43175649cc" },
  // One new append-only table with guard triggers; payment_events_type_valid is only widened.
  { tag: "0040_refund_obligations", sha256: "211c7db104036fc74cb08c668e9bf5b26d8f038915b1ab8232d8a79d2e20bfbb" },
  // Versioned commission policies and the append-only order financial journal; the markets
  // price CHECK is only relaxed so activation no longer depends on a legacy unit price.
  { tag: "0041_wave07_financial_journal", sha256: "4403b20eefd37d18cfe29086722946975a4765192ad5b3cc86b089ac54347cf0" },
  // Two additive cash tables with transition-guard triggers; no existing table or row changes.
  { tag: "0042_wave08_cash_engines", sha256: "44e4a812ae36f25ef2210627741e76898e02ddf58c1e5ec78abb3379798a326d" },
  // Six additive compliance tables; policies start DRAFT and no legal entity row is seeded.
  { tag: "0043_wave09_policy_consent_compliance", sha256: "29127432970d98e5a98e138ed78b9cfe781fa35a6f0366762b6ab36786b12316" },
  // Seven additive trust/support/WhatsApp tables, review and consent triggers, and five reason
  // codes; marketplace_reports_target_type_valid is only widened. WhatsApp intents stay NOT_SENT.
  { tag: "0044_wave10_trust_support_whatsapp", sha256: "edb8ca5702215790271b405cc086152fb1fb8ea3090d599008a7a828b3bb50e0" },
  // C1 search foundation: one new table, two defaulted columns on offers, indexes, pg_trgm and two
  // triggers that only mark search documents stale. No existing value changes.
  { tag: "0045_c1_sql_search", sha256: "945ccc5622390b1a6a2e9af94aaa2d9010ac8b0e164de3b90571742dc1b05a5c" },
  { tag: "0046_d1_d2_business_foundation", sha256: "5d2c6fc28d2f910528d43a3e4efb7676bf7839a1fd90a30c1c39a78d887765db" },
  // Integration: nullable offers.business_profile_id, an index and an owner/market guard trigger.
  { tag: "0047_business_listing_association", sha256: "f524e2c36c1304ef95accddf8f62c412eb2e8d08ca7f365a1f57d155aed45878" },
  // D3-A operating metadata is one-to-one with D2 identity; no parallel listing link or verification state.
  { tag: "0048_d3a_native_business_d2_link", sha256: "9beee24dbfd31cd5f58b0705348266930baf5004cdb21ee0b2cdddd833af7003" },
  { tag: "0049_d4_business_delegations", sha256: "74cabd4bd6ce17220af24c783d0522cf0c87901f91b5263503595799c2d37591" },
  // D5 adds revocable persisted employee sessions and an explicit bounded capability set.
  { tag: "0050_normal_nico_minoru", sha256: "50cc9e7ca9ec351d26df4ca0e8e0fc5d7c19d1c9e724b0735b91d0908bb121ac" },
  // D16 adds default-closed legal capability approvals and append-only incident records.
  { tag: "0051_d16_legal_readiness_incidents", sha256: "d0e8f19788d18b531a82dcb929bd747d1fb978f54cd25d029e7fd388ddac12f2" },
  { tag: "0052_d16_readiness_constraints", sha256: "e059800b4aa2f6f88171cc705cd0d955bebb8cc1b2d84274c71b9fbc34c265ff" },
  // Country intake starts unresolved for JO/KW/SA; no legal positions or active approval are seeded.
  { tag: "0053_d16_country_legal_intake", sha256: "1c74587d36ec1d2f255321023b1441bb0b2113fcde1960b045432a09d2b9ede3" },
  // D17 adds disposable per-conversation summaries plus the trigram index behind owner-scoped search.
  { tag: "0054_conversation_memory", sha256: "7112f4a23aba466fabb9dcf43ac4da6207b649c597f53cf70c168c0976e1d700" },
  // D16 makes incident records append-only after closure and requires a matching OPENED event.
  { tag: "0055_d16_incident_integrity", sha256: "88cc4b7da6a788bb27478b1fc07f0160cc536dd36d7b9d3e39e684d8e277d4bd" },
  // New orders reconcile immutable line items with the financial header; legacy rows remain untouched.
  { tag: "0056_order_line_integrity", sha256: "cf43a95bfe0d9418aa9f0d9b3fe862b8e131116299dca92be3ac5815028c234c" },
  // Connect is separate from marketplace cart, orders, dues and financial journal.
  { tag: "0057_dinar_connect", sha256: "4376a15434f865f4faf4a751df90f8a2de8dd5d1fe0d0e9b98c0ccbc637dcebd" },
  { tag: "0058_connect_projection_hardening", sha256: "3ee1e9ec70af16c93fc2da80f2acac5cde30da5d6abc9e337b932716097aa864" },
  { tag: "0059_connect_readonly_team", sha256: "f47049420d4b63b77c07c88e3866ad95f173616b3ce48aa3d8a355b426fb556d" },
  { tag: "0060_connect_participation_mode", sha256: "5691852fafdc9a2410f4cf08139d6b6207b7192043ad948c71e273d60510a0d8" },
  { tag: "0061_driver_location_sharing", sha256: "fcf438b0ebfc10daa2107e63b29846fdfa70a679552de5321a1a2f79c9102177" },
  { tag: "0062_account_identities", sha256: "a109f2fdd27eda8bd17484ab8e78080570de1df4a99076b0ef329c2eb613b071" },
  { tag: "0063_volatile_xorn", sha256: "d12c0cee16ec8444814c6f0a1ff8e17f9d47cb2b2eb192e226c0f1043911ed11" },
  // Welcome-screen ad exposures, buyer-authorised demand requests and match notices (additive).
  { tag: "0064_welcome_ads_demand_requests", sha256: "0460fd3750b97249d26102fda4543210d114977a00e6fafb09b533baa85cb23a" },
  // Phase-one 0% independent-driver commission: new agreements may snapshot rate 0 (constraint only).
  { tag: "0065_courier_commission_phase_one_zero", sha256: "1f489637f10c73b71c35dc54c6fed93bf3ab7ab92b0d011895a5cc6b0c2aea1d" },
  // Deal closure (owner-approved 2026-11-07/15): buyer-only handover code, 48 h window, audit events.
  { tag: "0066_order_handover_closure", sha256: "36326b1cf84ce67f785eaf3c744dc1af0049c2c926ec4e012ed669ee2f40917f" },
  // Staging-only Resend email notifications and email verification (owner commit 0510b41).
  { tag: "0067_curved_titania", sha256: "910cbbccbdb09815927a574b19462553b1d100df0d988bb036a7c1c06cb0e277" },
  // Monthly and annual subscription plans (owner-approved 2026-11-16): unique per plan, period, market.
  { tag: "0068_plan_period_catalog", sha256: "ee31d1126e7bf49034716c0d2b77e56e4a52b7d1aa8039307a9df4239f761aa0" },
  // Whop for Platforms (Qoder 17, renumbered from 0051): Whop platform money lives in five additive tables beside the simulation ledger; the
  // simulation-only payment tables are untouched, and every checkout is keyed to one order.
  { tag: "0069_whop_platforms", sha256: "6d7ef241130093589f1dbac44f3608a0a04ca01e69f9abbaa37b53174ca7a1d2" },
  // Owner decision 2026-11-25: 5% of the sale value for every category, published per market.
  { tag: "0070_commission_five_percent", sha256: "82477f01528da934f9ccb8629c3cedf648fae8d97d63d0fa524a0a103ce3ed5e" },
  { tag: "0071_subscription_provider_link", sha256: "101d16fda0730f1432ba7c727c046a5d0e141666391b530bd867792977555a36" },
  { tag: "0072_connect_binding_lifecycle", sha256: "4dfbd6c9f19c06c160fe6a0f1abadf47c26d5933ff98d2ddfaa62dd2ed5987ac" },
  { tag: "0073_connect_operations_confirmations", sha256: "75e39726f01f9f9528c883cf52f1858ea8c64cfd7e264bcbc5eab529ff2a4447" },
  { tag: "0074_smart_store_cards", sha256: "9015f8c9806551c7583228791e76cacd75c5d5a18ea6bfdc19cc195e0c305b91" },
  { tag: "0075_connect_tool_cards", sha256: "6ac2349834a0fd87a180a8f877723f4097d254ad60b7c31336e9a2640b7f77ed" },
  { tag: "0076_connect_customer_write", sha256: "2a54f8285c99446c76c91999adffd6f298e12e6079093391bbef71f8c30f83d5" },
  { tag: "0077_connect_workflows", sha256: "12984b0f9e7a743bef841cabce897d29c3996a5f8ce53aaae24754c300dc894f" },
  { tag: "0078_arab_market_technical_readiness", sha256: "ca3a3bae46c33987e95e6c92032fbbbe523b1ef34d20048ccf4401bc97bae46c" },
  { tag: "0079_connect_store_payment_link", sha256: "a68b6fae2ceeefc4152173e77e415805f1c7759738341940f668ebceeb985c66" },
  { tag: "0080_promotion_whop_direct", sha256: "349adcec8cb2ae38eced81627e19049ecd4417818d43b4ab2de2ea7c341f3c16" },
  { tag: "0081_deal_payment_agreement", sha256: "6ef247e10be4285f9dd9294b7c7e4adad013b0a60f417c9a3ef3f728b593c133" },
  { tag: "0082_seller_classification", sha256: "ea1f353b5bcdf12860d44ed0042ca3728c3913a708ce12bf030a32d8d97a323f" },
  { tag: "0083_merchant_policies", sha256: "55128b78939943afe65dad9e3077897ec097efff0adcd5773873cdc7dbb5e856" },
  { tag: "0084_ad_placement_campaigns", sha256: "7cbe0edd26f6c6ed0d97778677e568d95d3aed4531788a865ef3abf72a6557f8" },
  // P2 (04/12): additive table for versioned deal terms; nothing existing changes.
  { tag: "0085_deal_terms_versions", sha256: "452ee474503b6efdbb6e125e7f9e3601287b21a6297c60f97af15d78fe80fb82" },
  // 1B (05/12): cart lines carry the chosen option values; additive, existing lines unchanged.
  { tag: "0086_cart_item_option_selection", sha256: "53db63eb224e51d872154aceb35769d8381cee6499ac5de8cb317ba12c2fc68d" },
  // PDF catalog import (05/12): new table for imports under review; nothing existing changes.
  { tag: "0087_catalog_imports", sha256: "8063bdba43e3369b973c47f4ecaf26807e1008bc5fde30fcd30e8dd522d0953e" },
  // Core readiness (06/12): additive driver public contact, sale reports and publication audit.
  { tag: "0088_contact_first_readiness", sha256: "fbbe01d1ea60e9b75f8b45d36556256196b7912bc7dfb592ed30933bd56c9ef6" },
  { tag: "0089_push_tokens", sha256: "8a446824ddd84be143065a3415fc57d28d12b13ff7aa1bdc8cadc0b5efd0e528" },
  { tag: "0090_top_bar_placement", sha256: "3dd7bd9562591b11a2a276c84d7ac9aacc720ba917f61f8078f3eeecd90708b6" },
  { tag: "0091_catalog_pdf_ocr", sha256: "6607882717a6b725b6989a95377921de6da7132b4c253cf28e05e6f2a018353a" },
  { tag: "0092_driver_public_card", sha256: "8c8a8989af57a3c25b1b87595aa97b32d2eb2ab3ab8ed209850589d2f7d7f2e1" },
  { tag: "0093_ad_personalization", sha256: "7cb02b8c3188cc5e676afe294a252eb03c9ed816465e2f0e09b6ce803508354b" },
  { tag: "0094_arab_markets_open_at_launch", sha256: "22e8769211526f46c398e0c9abe242e57b3ee05c2164a2963353eeface5a660c" },
  // Ads catalog completion: one nullable daily-budget column and widened CHECKs only; no row and
  // no price is inserted, and no financial path changes.
  { tag: "0095_ad_catalog_completion", sha256: "3c482e771f2b5ee35ce8c437f54f0787ddd32ae61aa002dfda7395c2ced1d526" },
  // Ads placement preferences: one additive table keyed by viewer and placement; no existing row
  // changes and no campaign is touched.
  { tag: "0096_ad_placement_preferences", sha256: "ca2f4b2aa3c85ae59ef84066a57ddb5e6b3f1d73bb28ee5b014a7807f1ee6e98" },
  // Ads creative reviews: one additive table keyed by listing; no existing row changes and no
  // campaign is cancelled.
  { tag: "0097_ad_creative_reviews", sha256: "4521f859e839843dbe50ddf313422c5bda18205df0ee69461ce0e81e99c51bfd" },
  // Ads click events: one additive table with hashed click facts; no existing row changes and no
  // money is charged from it.
  { tag: "0098_ad_click_events", sha256: "3d6a39eb8b13abd3e3061b282678b30a3199fa82671db9ebd99c7d8e9b5df114" },
  // Ads market-wide catalog scope: one widened CHECK only; the three market-wide ad placements may
  // carry a NULL category, so the approved catalog seed agrees with the schema. No row changes.
  { tag: "0099_ad_market_wide_catalog_scope", sha256: "f08cc5307652e9594c78ee2f447cd670a6e8b8a007cc67bd1b36379d08bd8c16" },
  // Ads listing reference: one nullable publication-time column on offers, a trigger that fills it
  // the first time a listing is PUBLISHED, and one partial index. No existing row is rewritten.
  { tag: "0100_offer_published_at", sha256: "2ddc8a6e5f33c61e6f44fb555a3e4729f873fb4f89b6b436f5830a2e5d7ea3d6" },
  // 0101 (2026-12-15): Product Boost is its own placement. Additive: widens
  // promotion_products_type_placement with ('PRODUCT_BOOST','PRODUCT_BOOST'); the legacy pair stays valid.
  { tag: "0101_product_boost_placement", sha256: "66e81d1e92a997d301f5ccf18fcf9e5591bc39c682080870295018c8ab99ec30" },
  // 0102 (2026-12-16): a Jassim Ads campaign remembers the conversation it was authorised in.
  // Additive: one nullable column on promotion_campaigns and one partial index. No row changes.
  { tag: "0102_promotion_campaign_conversation", sha256: "c770a16785dbfc5fb2bb3335c5eabe6000fd496c8b2116f84a01a564786c4a3e" },
  // 0103 (2026-12-16): Jassim Bird, a Jassim Ads campaign format. Additive: six new tables
  // (campaign rules and reward inventory, exposures, participations, attempts, rewards, events).
  { tag: "0103_jassim_bird", sha256: "c872db205b5acac106bcec297b81ab71a53df58bd6a6312e49962bf1813d99b4" },
  // 0104 (2026-12-16): Jassim Bird reward contact. One new table holding a winner's opt-in phone
  // number for one campaign's advertiser, erased on withdrawal, redemption or expiry; and the
  // business delegation capability check widened (strictly) with the two Bird employee capabilities.
  { tag: "0104_jassim_bird_contacts", sha256: "553bce7ba60675514fcbc9cf54222919b4483b0c98bd87cd379f8c00a624b4a6" },
  // 0105 (2026-12-16): the Jassim Bird live-paid check gains explicit NOT NULL guards on the end
  // time and price (a CHECK evaluating to NULL passed). Replaced NOT VALID, then validated. No row changes.
  { tag: "0105_jassim_bird_live_paid_not_null", sha256: "2c4ff8be6143df1256c83a15b85d2197d4c5a50cfd677ec4f8bf0465745c23a4" },
  // 0106 (2026-12-17): the Jassim Bird cash-prize check gains explicit NOT NULL guards on the amount
  // and currency (a CHECK evaluating to NULL passed). Replaced NOT VALID, then validated. No row changes.
  { tag: "0106_jassim_bird_cash_value_not_null", sha256: "5913961a1032d33d910b4181ecb78208b052f848b0d558be50d8e9e60328675c" },
  // 0107 (2026-12-17): a Jassim Bird cash reward must carry its amount and currency, as its campaign
  // must. A new check on bird_rewards, added NOT VALID, then validated. No row changes.
  { tag: "0107_jassim_bird_reward_cash_value", sha256: "6344865da5fbb31bd4f459a89e1cc8b2ef816c7a577b1020345bb7402837208b" },
  // 0108 (2026-12-17): an unlimited Jassim Bird prize must name its kind (a CHECK evaluating to NULL
  // passed). The same check with an IS NOT NULL guard, replaced NOT VALID, then validated. No row changes.
  { tag: "0108_jassim_bird_unlimited_kind_not_null", sha256: "d17226cdbac05c6d49fd2968487012c26d984348b18abb4d524423282e56de59" },
  // 0109 (2026-12-17): Jassim Bird row integrity: an attempt's outcome matches its answer and its reward,
  // the reward exists, the cash confirmation time matches the cash state, and a reward and a shared
  // contact belong to their campaign's merchant and winner. Checks and keys NOT VALID, then validated.
  { tag: "0109_jassim_bird_row_integrity", sha256: "cc68002a515fbe018545deb6e5f2bac776b97f91eb4f80004ad3082b81ed0a73" },
  // 0110 (2026-12-17): a Jassim Bird attempt that names a reward names one of its own campaign and
  // player (composite key to bird_rewards). NOT VALID, then validated. No row changes.
  { tag: "0110_jassim_bird_attempt_reward_owner", sha256: "96351eabc97b2ebb2462163eab25e9a6b62ea45a1ca29336c286d276b83fd37d" },
  // 0111 (2026-12-18): a live per-click campaign's budget may be raised, never lowered;
  // only the listing_promotions integrity trigger changes. No row changes.
  { tag: "0111_ads_live_budget_raise", sha256: "4a037fcd972af6733b8c6fcc495a47976b9f38062818d490386117c9767b4e31" },
  // 0112: a store-card click is recorded in ad_click_events with business_id;
  // exactly one subject per click (listing or store).
  { tag: "0112_ad_click_store_subject", sha256: "4d78d5067accb9a09646d25c8ae958545a299ade6cbc722e756735823ad749dd" },
  // 0113 (2026-12-18, Jassim Bird): account deletion erases shared numbers and closes open rounds with
  // its own reason; two allowed-value lists grow, no row changes.
  { tag: "0113_bird_account_deletion", sha256: "e7077714af5f48a4f9d823a39966fa03bdd4fb96b8a4da771f9c47bf8fd5d786" },
  // 0114 (2026-12-19, batch 1): listing views, requests for quotes and the services request board;
  // five new tables, no existing row changes.
  { tag: "0114_views_rfq_service_requests", sha256: "004430555021a3c45a81090b405133e1a77888fec57d58382a2589404aea083c" },
  // 0115 (2026-12-20, step 3): listing_embeddings for the semantic search stage; one additive table.
  { tag: "0115_listing_embeddings", sha256: "7522ec7acbe92e873638c7f6a02f811c8c8bb67b4ba4d190d4610b5bd115a3eb" },
  // 0116 (2026-12-20): embedding_usage_daily, the durable daily embeddings usage record; one additive table.
  { tag: "0116_embedding_usage_daily", sha256: "98fff1319cfa324f9b646e339e993a57636da9dc9e3d1e32b23a473e15014209" },
  // 0117 (2026-12-20, deal thread batch): push_preferences accepts the DEALS category; check widened only.
  { tag: "0117_push_preferences_deals", sha256: "4a886b5ba7ef984e8ff6cd8c441ba46432257384d80aa0a17c7c67fc5d8cf8a2" },
  // 0118 (2026-12-21, plan advisor PR-1): plan_advisor_state, suggestion frequency per owner and trigger; one additive table.
  { tag: "0118_plan_advisor_state", sha256: "8f9075d2e5d88809081071fd08a91c12a0d0dbdfdc9403650f2d5d40196eda4d" },
  // 0119 (2026-12-21, plan advisor PR-4): plan_advisor_daily_stats, text-free daily counts per trigger, plan and event; one additive table.
  { tag: "0119_plan_advisor_daily_stats", sha256: "2b9ba5b0e630c6ebd73e71e14e6656ea56baf50458f3619d2adba24542d57cdb" },
  // 0120 (2026-12-22, Connect trial): connect_trials, one three-day trial row per account; one additive table.
  { tag: "0120_connect_trials", sha256: "7b7a8f323df99b731c44953634a29bd115c495f38f3599808660810e33ff1515" },
  // 0121 (2026-12-22, Connect manual link): connect_manual_requests, one row per request sent to a business with no system; one additive table.
  { tag: "0121_connect_manual_requests", sha256: "0d07ae612b7ab3008a0a1758d2d5bc14d28a79df2f4eff27a7eadb5318e92a76" },
  // 0122 (2026-12-22, Connect card ads): connect_offer_id on promotion_campaigns and store_promotions, subject CHECK widened to CONNECT_CARD; additive.
  { tag: "0122_connect_card_promotions", sha256: "33b6e73a115948ddf3495aec030798445512fc7a5c0ce3059bf081202a50556a" },
  { tag: "0123_notification_prefs_log", sha256: "8595eef7deec0cae1dca644401396227c05959ed46520579479fd544a8560254" },
  // 0124 (2026-12-22, Search S3): nullable jsonb "deal" on connect_offers (regular price, end, label); additive.
  { tag: "0124_connect_offer_deals", sha256: "386ae5dcdbfa3c016c893ae689c9735924d24f105a3718969b3df15dd74f2e12" },
  // 0125 (2026-12-23, Connect deal payments): deal payment agreement/event subject may be a Connect confirmation; additive.
  { tag: "0125_connect_deal_payments", sha256: "cdb71353c75f917749617ddb292ae23816f1247238110c4dafe1b43856af4fc3" },
  // 0126 (2026-12-23, Connect public preview): connect_public_catalogs snapshot, listed only after an independent admin review; additive.
  { tag: "0126_connect_public_catalogs", sha256: "bc3e37638770288e574a124379533bac0083dd14d875c07cf82d1de8c5a16f4a" },
  // 0127 (2026-12-23, Connect shopping P2): connect_offers.options, the store's own item choices; additive.
  { tag: "0127_connect_offer_options", sha256: "babdaf02b31a78521aeca81058e151409ae406fc1ae26da233042dfe07b4687b" },
  // 0128 (2026-12-24, voice savings): account_media_usage_daily, per-account counts of paid extras; additive.
  { tag: "0128_account_media_usage", sha256: "bcebf9d93a9439b8c38952f28491731ca79df04aa8b2354fa96efe51ec262a1d" },
  // 0129 (2026-12-24, paid extras): one-time purchases and what they still give; usage kinds gain LISTINGS; additive.
  { tag: "0129_paid_extras", sha256: "1c981d40b2f758d7588e79cdd35b784ef11e97432066d451162bc498fdedd5bb" },
  // 0130 (2026-12-24, voice profiles): account_voice_preferences, the voice an account chose; additive.
  { tag: "0130_account_voice_preferences", sha256: "ce572896b942d64c51c9e59e2207df98eaac742e313f49c1badab55e74f23b53" },
  // 0131 (2026-12-24, partner model): one published price row for DeepSeek V4.1 Flash; data only, keeps an existing price.
  { tag: "0131_partner_model_price", sha256: "78493196daa74297ed2c775ee2b8eee0e741fb7d705b45b88957592c0e16695b" },
  // 0132 (2026-12-24, my place): account_places, one consented coarse place per account, and driver_profiles.company_name; additive.
  { tag: "0132_account_places", sha256: "731be0b967ddfe5ca430d750e713b0b1bbdfa6e696c7d48e411445aae3009860" },
  // 0133 (2026-12-26, «جاسم ادفع»): account_saved_cards (the provider's card reference) and account_card_charges; additive.
  { tag: "0133_saved_cards", sha256: "a759f51269817c871243961c86cae88e82b41611996d92c21c1acf507e5afb41" },
  // 0134 (2026-12-26, direct orders): account_order_preferences, saved order details and a seller's automatic acceptance; additive.
  { tag: "0134_order_preferences", sha256: "cb397687712ef6f9596f5a83e7e8da3e7de9c60ffd0c9dc9aa760ea0eaa2c39c" },
  // 0135 (2026-12-26, direct orders): order_deliveries and driver_profiles.company_licence; additive.
  { tag: "0135_order_deliveries", sha256: "f55679880f2cf902cccc35c90fe4c4b3419ee1df4ed640c61fb875941d67021c" },
  // 0136 (2026-12-26, «روح بِع لي»): listing_sales_rules and sales_agent_events; additive.
  { tag: "0136_sales_agent", sha256: "3cf7d405a7f089e4d7fcf42e87abffdf1ef8205f0fc70fa472eec94f2eecf5d0" },
  // 0137 (2026-12-26, store package): two more products in the account_extra_purchases check.
  { tag: "0137_sales_store_package", sha256: "16dbdaa5ead1c39d2a714e140893f715dccf083d926567c24062653f71d4eabe" },
  // 0138 (2026-12-28, orders from store ads): one nullable column and two more event types; additive.
  { tag: "0138_store_ad_orders", sha256: "c300f62c97abc7588371261ea3533a1c3efca85155206b0e3ab1c2dcfe55a775" },
  // 0139 (2026-12-28, connected stores' photos): one nullable column; additive.
  { tag: "0139_connect_offer_photo", sha256: "bf5a2908469efa4cd5d392bd6817b38731ce33f5cc05b669430229eb94c21276" },
  // 0140 (2026-12-31, learned search rewrites): one new table; additive.
  { tag: "0140_search_rewrites", sha256: "944f1e2dd4da140202bacf78ec4066c54044d5d8b6de475ea194c8e45124e931" },
  // 0141 (2026-12-31, Jassim Partner Network registry): one new table; additive.
  { tag: "0141_partner_registry", sha256: "73595e5822e84cf0dc763864e90f669ced2d20ffbb3faee0588e41cb00cec8d1" },  // 0142 (2026-12-31, delivery standard): delivery event log; additive.
  { tag: "0142_delivery_events", sha256: "a2a35b213d803c2d9bca90ff81210febaeb1311cd172bc2aca273f70ee6d80da" },
  // 0143 (2027-01-01, per-order driver fare): two nullable columns and a check; additive.
  { tag: "0143_delivery_fare", sha256: "829af8f93ff99bbc26f5c2a8771a820fbee8ed09a573f54a3d040cba2bb48da0" },
  // 0144 (2027-01-01, store's own delivery): widens the delivery kind check; additive.
  { tag: "0144_delivery_own", sha256: "58397ed409fed5129686875d837aa9e42c6a0aa059a46d7a8b6abbb731dfd55d" },
  // 0145 (2027-01-01, how a driver works): five driver_profiles columns with defaults; additive.
  { tag: "0145_driver_work", sha256: "10dac19570bc9197c4cebc6fddf2d8b6ae07f5286071db760f1b0d4f4c75dfd6" },
  // 0146 (2027-01-01, a store's fixed driver): three nullable columns and a check; additive.
  { tag: "0146_fixed_driver", sha256: "976396626b9d18f33b6bd7dfbb793b1fdab031fafb65b13cd717378b645b18e5" },
  // 0147 (2027-01-01, Jassim Ride inside Connect): one new table; additive.
  { tag: "0147_ride_requests", sha256: "74a4ce567fc581f0ed5357cd666eb3ef1b5ca9a74626d55590c0705fd9ef15c7" },
  // 0148 (2027-01-01, CV contact): one nullable column with a shape check; additive.
  { tag: "0148_candidate_contact_email", sha256: "804bc67f8df466c0d17e065ba318a6fa69392d6097492887e4cd068fde8c153a" },
];
export const EXPECTED_JOURNAL_ENTRIES =
  EXPECTED_BASELINE_MIGRATIONS + REVIEWED_PENDING_MIGRATIONS.length;

export interface CloneMigrationTarget {
  connectionString: string;
  proxyHost: string;
  proxyPort: number;
  serverIdentity: string;
  databaseName: string;
  databaseUser: string;
  caCertificate: string;
}

function required(env: NodeJS.ProcessEnv, key: string): string {
  const value = env[key]?.trim();
  if (!value) throw new Error(`Missing required clone setting: ${key}`);
  return value;
}

function parsePort(value: string, key: string): number {
  if (!/^\d{1,5}$/.test(value)) throw new Error(`Invalid clone setting: ${key}`);
  const port = Number(value);
  if (port < 1 || port > 65535) throw new Error(`Invalid clone setting: ${key}`);
  return port;
}

function parseDatabaseUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error("Invalid clone database URL.");
  }
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !url.username ||
    !url.password ||
    url.pathname.length <= 1 ||
    url.hash ||
    [...url.searchParams.keys()].some((key) => key !== "sslmode") ||
    (url.searchParams.has("sslmode") && url.searchParams.get("sslmode") !== "verify-full")
  ) {
    throw new Error("Clone database URL must use PostgreSQL credentials and verified TLS.");
  }
  return url;
}

function proxyEndpoint(host: string, port: number, key: string): string {
  const normalizedHost = host.toLowerCase();
  if (
    normalizedHost !== host ||
    !/^[a-z0-9.-]+\.proxy\.rlwy\.net$/.test(normalizedHost) ||
    normalizedHost.includes("..")
  ) {
    throw new Error(`Invalid Railway proxy host: ${key}`);
  }
  return `${normalizedHost}:${port}`;
}

function serviceIdentity(value: string, key: string): string {
  if (
    value !== value.toLowerCase() ||
    !/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.railway\.internal$/.test(value)
  ) {
    throw new Error(`Invalid Railway service identity: ${key}`);
  }
  return value;
}

function normalizedFingerprint(value: string): string {
  const normalized = value.replaceAll(":", "").toUpperCase();
  if (!/^[A-F0-9]{64}$/.test(normalized)) {
    throw new Error("Invalid clone CA fingerprint.");
  }
  return normalized;
}

export function resolveCloneMigrationTarget(
  env: NodeJS.ProcessEnv = process.env,
): CloneMigrationTarget {
  if (env.NODE_ENV !== "development") {
    throw new Error("Clone migrations are allowed only in development.");
  }
  if (env.DINAR_MIGRATION_TARGET !== CLONE_MODE) {
    throw new Error("Explicit Railway clone migration mode is required.");
  }
  if (env.DINAR_CLONE_MIGRATION_ACK !== ACKNOWLEDGEMENT) {
    throw new Error("Explicit clone-only migration acknowledgement is required.");
  }

  const canonicalValue = required(env, "DINAR_DEV_DATABASE_URL");
  const canonicalUrl = parseDatabaseUrl(canonicalValue);
  const canonicalEndpoint = `${canonicalUrl.hostname.toLowerCase()}:${canonicalUrl.port}`;
  const canonicalIdentity = "postgres-57f7f853.railway.internal";

  const cloneValue = required(env, "DINAR_CLONE_DATABASE_URL");
  const cloneUrl = parseDatabaseUrl(cloneValue);
  const proxyHost = required(env, "DINAR_CLONE_PROXY_HOST");
  const proxyPort = parsePort(required(env, "DINAR_CLONE_PROXY_PORT"), "DINAR_CLONE_PROXY_PORT");
  const cloneEndpoint = proxyEndpoint(proxyHost, proxyPort, "DINAR_CLONE_PROXY_HOST");
  const serverIdentity = serviceIdentity(
    required(env, "DINAR_CLONE_SERVER_IDENTITY"),
    "DINAR_CLONE_SERVER_IDENTITY",
  );
  const databaseName = required(env, "DINAR_CLONE_DATABASE_NAME");
  const databaseUser = required(env, "DINAR_CLONE_DATABASE_USER");

  if (
    cloneUrl.hostname !== proxyHost ||
    Number(cloneUrl.port) !== proxyPort ||
    decodeURIComponent(cloneUrl.pathname.slice(1)) !== databaseName ||
    decodeURIComponent(cloneUrl.username) !== databaseUser
  ) {
    throw new Error("Clone URL does not match the approved endpoint, database, and user.");
  }

  const productionHost = required(env, "DINAR_PRODUCTION_PROXY_HOST");
  const productionPort = parsePort(
    required(env, "DINAR_PRODUCTION_PROXY_PORT"),
    "DINAR_PRODUCTION_PROXY_PORT",
  );
  const productionEndpoint = proxyEndpoint(
    productionHost,
    productionPort,
    "DINAR_PRODUCTION_PROXY_HOST",
  );
  const productionIdentity = serviceIdentity(
    required(env, "DINAR_PRODUCTION_SERVER_IDENTITY"),
    "DINAR_PRODUCTION_SERVER_IDENTITY",
  );

  if (
    cloneEndpoint === canonicalEndpoint ||
    cloneEndpoint === productionEndpoint ||
    serverIdentity === canonicalIdentity ||
    serverIdentity === productionIdentity
  ) {
    throw new Error("Canonical development and production targets are forbidden.");
  }
  if (productionEndpoint === canonicalEndpoint || productionIdentity === canonicalIdentity) {
    throw new Error("Canonical and production denylist settings are ambiguous.");
  }

  if (env.DATABASE_URL) {
    const legacyEndpoint = parseDatabaseUrl(env.DATABASE_URL);
    if (`${legacyEndpoint.hostname.toLowerCase()}:${legacyEndpoint.port}` === cloneEndpoint) {
      throw new Error("Clone endpoint matches the workspace database URL.");
    }
  }

  const caCertificate = required(env, "DINAR_CLONE_CA_CERT");
  const expectedFingerprint = normalizedFingerprint(
    required(env, "DINAR_CLONE_CA_FINGERPRINT_SHA256"),
  );
  let actualFingerprint: string;
  try {
    actualFingerprint = normalizedFingerprint(
      new X509Certificate(caCertificate).fingerprint256,
    );
  } catch {
    throw new Error("Clone CA certificate is invalid.");
  }
  if (actualFingerprint !== expectedFingerprint) {
    throw new Error("Clone CA fingerprint does not match the independently pinned value.");
  }

  return {
    connectionString: cloneValue,
    proxyHost,
    proxyPort,
    serverIdentity,
    databaseName,
    databaseUser,
    caCertificate,
  };
}

export function verifiedCloneDatabaseCredentials(
  connectionString: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const target = resolveCloneMigrationTarget(env);
  if (connectionString !== target.connectionString) {
    throw new Error("Clone connection does not match the approved clone target.");
  }
  const url = parseDatabaseUrl(connectionString);
  const ssl: ConnectionOptions = {
    ca: target.caCertificate,
    rejectUnauthorized: true,
    minVersion: "TLSv1.2",
    checkServerIdentity: (_proxyHostname, certificate) =>
      checkServerIdentity(target.serverIdentity, certificate),
  };
  return {
    host: url.hostname,
    port: Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
    ssl,
  };
}

export function assertCloneDatabaseIdentity(
  identity: {
    databaseName: string;
    databaseUser: string;
    serverPort: number;
    ssl: boolean;
    readOnly: boolean;
  },
  target: Pick<CloneMigrationTarget, "databaseName" | "databaseUser">,
): void {
  if (
    identity.databaseName !== target.databaseName ||
    identity.databaseUser !== target.databaseUser ||
    identity.serverPort !== 5432 ||
    identity.ssl !== true ||
    identity.readOnly !== true
  ) {
    throw new Error("Connected database failed the read-only clone identity check.");
  }
}

export function assertCloneMigrationBaseline(
  rows: Array<{ hash: string; created_at: string }>,
  expected: Array<{ hash: string; when: number }>,
): void {
  if (
    rows.length !== EXPECTED_BASELINE_MIGRATIONS ||
    expected.length !== EXPECTED_BASELINE_MIGRATIONS
  ) {
    throw new Error("Clone is not at the expected 28-migration baseline.");
  }
  for (let index = 0; index < EXPECTED_BASELINE_MIGRATIONS; index += 1) {
    if (
      rows[index].hash !== expected[index].hash ||
      rows[index].created_at !== String(expected[index].when)
    ) {
      throw new Error("Clone migration ledger does not match the checked-in baseline.");
    }
  }
}

/** Rejects a journal whose length, or any migration past the baseline, differs from the reviewed set. */
export function assertCloneMigrationJournal(
  entries: Array<{ tag: string; sha256: string }>,
): void {
  if (entries.length !== EXPECTED_JOURNAL_ENTRIES) {
    throw new Error(
      `Migration journal has ${entries.length} entries; the reviewed clone plan expects ${EXPECTED_JOURNAL_ENTRIES}.`,
    );
  }
  REVIEWED_PENDING_MIGRATIONS.forEach((reviewed, offset) => {
    const entry = entries[EXPECTED_BASELINE_MIGRATIONS + offset];
    if (entry.tag !== reviewed.tag || entry.sha256 !== reviewed.sha256) {
      throw new Error(`Migration ${reviewed.tag} differs from its reviewed version.`);
    }
  });
}
