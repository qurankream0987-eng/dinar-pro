-- Owner decision: every Arab League market is open from launch (no market starts COMING_SOON).
-- Only markets still in COMING_SOON are opened; a DISABLED or LIMITED market is an administrator's
-- later decision and is left untouched. Administrators keep managing each market's status.
-- The market-level unit price is a legacy pre-flexible-pricing field (listing prices are per
-- listing); the markets_price_valid constraint needs it on an open market, so it is set to one
-- whole unit of the local currency where missing, matching the existing JO/KW/SA rows.
UPDATE "markets" SET
  "unit_price_minor" = COALESCE("unit_price_minor", (10 ^ "minor_unit_scale")::integer),
  "is_active" = true,
  "status" = 'ACTIVE',
  "updated_at" = now()
WHERE "id" IN ('AE','BH','DZ','EG','IQ','JO','KM','DJ','KW','LB','LY','MA','MR','OM','PS','QA','SA','SO','SD','SY','TN','YE')
  AND "status" = 'COMING_SOON';
--> statement-breakpoint
INSERT INTO "market_price_versions" ("id", "market_id", "currency_code", "unit_price_minor", "minor_unit_scale", "effective_from")
SELECT 'launch-' || m."id", m."id", m."currency_code", m."unit_price_minor", m."minor_unit_scale", now()
FROM "markets" m
WHERE m."id" IN ('AE','BH','DZ','EG','IQ','JO','KM','DJ','KW','LB','LY','MA','MR','OM','PS','QA','SA','SO','SD','SY','TN','YE')
  AND m."unit_price_minor" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "market_price_versions" v WHERE v."market_id" = m."id")
ON CONFLICT DO NOTHING;
