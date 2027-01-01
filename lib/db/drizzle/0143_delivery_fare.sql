-- The independent driver's fare for one order (2027-01-01, DINAR_DELIVERY_FARE): the driver offers a price while
-- the request waits, and the party who asked accepts it before the delivery starts. Kept in the order's own
-- currency and minor units; Jassim holds none of it. Additive.
-- Rollback: ALTER TABLE "order_deliveries" DROP CONSTRAINT "order_deliveries_fare_valid", DROP COLUMN "fare_state", DROP COLUMN "fare_minor";
ALTER TABLE "order_deliveries" ADD COLUMN "fare_minor" integer;--> statement-breakpoint
ALTER TABLE "order_deliveries" ADD COLUMN "fare_state" text;--> statement-breakpoint
ALTER TABLE "order_deliveries" ADD CONSTRAINT "order_deliveries_fare_valid" CHECK (("fare_state" IS NULL AND "fare_minor" IS NULL) OR ("fare_state" IN ('PROPOSED','ACCEPTED') AND "fare_minor" > 0 AND "fare_minor" <= 100000000 AND "kind" = 'DRIVER'));
