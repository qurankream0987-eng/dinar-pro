-- Jassim Ads (2026-12-18): a seller may raise the budget of a live per-click campaign from the
-- sandbox wallet. Only the integrity trigger changes: budget_minor and budget_promo_minor leave the
-- immutable contract list and may only grow, on an ACTIVE or PAUSED campaign that already has a
-- budget, with no spend or release moving in the same update. Every other rule is unchanged
-- (window fixed after activation, terminal status final, spend and release only grow, and the
-- listing_promotions_budget_valid check still holds spend + release <= budget). No row changes.
CREATE OR REPLACE FUNCTION listing_promotions_integrity() RETURNS trigger AS $$
DECLARE
  listing_owner text;
  listing_market text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT "seller_id", "market_id" INTO listing_owner, listing_market FROM "offers" WHERE "id" = NEW."listing_id";
    IF listing_owner IS DISTINCT FROM NEW."seller_id" OR listing_market IS DISTINCT FROM NEW."market_id" THEN
      RAISE EXCEPTION 'listing_promotions seller and market must match the listing' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW."listing_id" IS DISTINCT FROM OLD."listing_id"
    OR NEW."seller_id" IS DISTINCT FROM OLD."seller_id"
    OR NEW."market_id" IS DISTINCT FROM OLD."market_id"
    OR NEW."product_id" IS DISTINCT FROM OLD."product_id"
    OR NEW."product_name_snapshot" IS DISTINCT FROM OLD."product_name_snapshot"
    OR NEW."category_id_snapshot" IS DISTINCT FROM OLD."category_id_snapshot"
    OR NEW."price_minor_snapshot" IS DISTINCT FROM OLD."price_minor_snapshot"
    OR NEW."currency_code_snapshot" IS DISTINCT FROM OLD."currency_code_snapshot"
    OR NEW."placement_snapshot" IS DISTINCT FROM OLD."placement_snapshot"
    OR NEW."duration_days_snapshot" IS DISTINCT FROM OLD."duration_days_snapshot"
    OR NEW."payment_mode" IS DISTINCT FROM OLD."payment_mode"
    OR NEW."idempotency_key" IS DISTINCT FROM OLD."idempotency_key"
    OR NEW."product_type_snapshot" IS DISTINCT FROM OLD."product_type_snapshot"
    OR NEW."charging_mode_snapshot" IS DISTINCT FROM OLD."charging_mode_snapshot"
    OR NEW."pricing_version_snapshot" IS DISTINCT FROM OLD."pricing_version_snapshot"
    OR NEW."refund_policy_snapshot" IS DISTINCT FROM OLD."refund_policy_snapshot"
    OR NEW."priority_weight_snapshot" IS DISTINCT FROM OLD."priority_weight_snapshot"
    OR NEW."unit_charge_minor_snapshot" IS DISTINCT FROM OLD."unit_charge_minor_snapshot"
    OR NEW."payment_source" IS DISTINCT FROM OLD."payment_source"
    OR NEW."entitlement_id" IS DISTINCT FROM OLD."entitlement_id"
    OR NEW."tax_minor" IS DISTINCT FROM OLD."tax_minor"
    OR NEW."tax_policy_version" IS DISTINCT FROM OLD."tax_policy_version"
    OR (OLD."payment_reference" IS NOT NULL AND NEW."payment_reference" IS DISTINCT FROM OLD."payment_reference")
  THEN
    RAISE EXCEPTION 'listing_promotions contract snapshot is immutable' USING ERRCODE = '23514';
  END IF;
  -- 0111 (2026-12-18): a live per-click budget may be raised, never lowered. The raise is the only
  -- budget change: the campaign is ACTIVE or PAUSED and stays so, it already had a budget, spend and
  -- release do not move in the same change, and the promotional share grows by no more than the raise.
  -- The wallet posts the matching reserve in the same transaction.
  IF NEW."budget_minor" IS DISTINCT FROM OLD."budget_minor" OR NEW."budget_promo_minor" IS DISTINCT FROM OLD."budget_promo_minor" THEN
    IF NOT (
      OLD."status" IN ('ACTIVE', 'PAUSED')
      AND NEW."status" = OLD."status"
      AND OLD."budget_minor" IS NOT NULL
      AND NEW."budget_minor" > OLD."budget_minor"
      AND NEW."budget_promo_minor" >= OLD."budget_promo_minor"
      AND NEW."budget_promo_minor" - OLD."budget_promo_minor" <= NEW."budget_minor" - OLD."budget_minor"
      AND NEW."spent_minor" = OLD."spent_minor"
      AND NEW."released_minor" = OLD."released_minor"
    ) THEN
      RAISE EXCEPTION 'listing_promotions budget may only be raised on a live per-click campaign' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW."spent_minor" < OLD."spent_minor" OR NEW."released_minor" < OLD."released_minor" THEN
    RAISE EXCEPTION 'listing_promotions spend and release only grow' USING ERRCODE = '23514';
  END IF;
  -- The window is fixed once the campaign has started; pausing never extends it.
  IF OLD."status" <> 'PENDING_PAYMENT' AND (NEW."starts_at" IS DISTINCT FROM OLD."starts_at" OR NEW."expires_at" IS DISTINCT FROM OLD."expires_at") THEN
    RAISE EXCEPTION 'listing_promotions window is immutable after activation' USING ERRCODE = '23514';
  END IF;
  -- Terminal campaigns never come back; a new purchase is a new campaign. Releasing an
  -- unused budget is the only change a terminal campaign accepts.
  IF OLD."status" IN ('EXPIRED', 'CANCELLED', 'PAYMENT_FAILED', 'BUDGET_EXHAUSTED') AND (NEW."status" IS DISTINCT FROM OLD."status" OR NEW."spent_minor" <> OLD."spent_minor") THEN
    RAISE EXCEPTION 'listing_promotions terminal status is final' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
