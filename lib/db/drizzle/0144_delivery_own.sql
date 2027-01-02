-- The store that carries its own order (2027-01-01, DINAR_DELIVERY_OWN): a delivery row of kind OWN, carried by the
-- seller's own account, so the buyer follows the same tracking steps and the buyer's code ends it. Additive: the
-- kind check only gains a case.
-- Rollback: ALTER TABLE "order_deliveries" DROP CONSTRAINT "order_deliveries_kind_valid"; ALTER TABLE "order_deliveries" ADD CONSTRAINT "order_deliveries_kind_valid" CHECK (("kind" = 'DRIVER' AND "driver_id" IS NOT NULL) OR ("kind" IN ('LINK','SYSTEM') AND "partner_id" IS NOT NULL)); (after removing OWN rows)
ALTER TABLE "order_deliveries" DROP CONSTRAINT "order_deliveries_kind_valid";--> statement-breakpoint
ALTER TABLE "order_deliveries" ADD CONSTRAINT "order_deliveries_kind_valid" CHECK (("kind" IN ('DRIVER','OWN') AND "driver_id" IS NOT NULL) OR ("kind" IN ('LINK','SYSTEM') AND "partner_id" IS NOT NULL));
