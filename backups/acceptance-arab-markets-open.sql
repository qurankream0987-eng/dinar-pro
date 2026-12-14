-- Acceptance only (Postgres-J--D). Opens the 22 Arab markets still COMING_SOON (same as migration 0094).
-- Does not touch DISABLED/LIMITED markets and writes nothing to the migrations table.
\set ON_ERROR_STOP on
SELECT id, status, is_active, currency_code, unit_price_minor FROM markets
WHERE id IN ('AE','BH','DZ','EG','IQ','JO','KM','DJ','KW','LB','LY','MA','MR','OM','PS','QA','SA','SO','SD','SY','TN','YE') ORDER BY id;

BEGIN;
UPDATE "markets" SET
  "unit_price_minor" = COALESCE("unit_price_minor", (10 ^ "minor_unit_scale")::integer),
  "is_active" = true, "status" = 'ACTIVE', "updated_at" = now()
WHERE "id" IN ('AE','BH','DZ','EG','IQ','JO','KM','DJ','KW','LB','LY','MA','MR','OM','PS','QA','SA','SO','SD','SY','TN','YE')
  AND "status" = 'COMING_SOON';
INSERT INTO "market_price_versions" ("id","market_id","currency_code","unit_price_minor","minor_unit_scale","effective_from")
SELECT 'launch-' || m."id", m."id", m."currency_code", m."unit_price_minor", m."minor_unit_scale", now()
FROM "markets" m
WHERE m."id" IN ('AE','BH','DZ','EG','IQ','JO','KM','DJ','KW','LB','LY','MA','MR','OM','PS','QA','SA','SO','SD','SY','TN','YE')
  AND m."unit_price_minor" IS NOT NULL
  AND NOT EXISTS (SELECT 1 FROM "market_price_versions" v WHERE v."market_id" = m."id")
ON CONFLICT DO NOTHING;
COMMIT;

-- Verify: expect 22 ACTIVE rows, and 0 active non-Arab markets.
SELECT count(*) AS arab_active FROM markets
WHERE is_active AND status = 'ACTIVE'
  AND id IN ('AE','BH','DZ','EG','IQ','JO','KM','DJ','KW','LB','LY','MA','MR','OM','PS','QA','SA','SO','SD','SY','TN','YE');
SELECT count(*) AS other_active FROM markets
WHERE is_active AND id NOT IN ('AE','BH','DZ','EG','IQ','JO','KM','DJ','KW','LB','LY','MA','MR','OM','PS','QA','SA','SO','SD','SY','TN','YE');
