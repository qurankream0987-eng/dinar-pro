-- A store's fixed driver for set hours (2027-01-01, item 8, DINAR_FIXED_DRIVER): the seller names a driver who
-- already delivered for them and the hours (minutes of the day, market time); in those hours Jassim suggests that
-- driver first. Each order is still a request the driver accepts; no contract or payment is arranged by Jassim.
-- Additive. Rollback: ALTER TABLE "account_order_preferences" DROP CONSTRAINT "account_order_preferences_fixed_hours_valid", DROP COLUMN "fixed_driver_id", DROP COLUMN "fixed_from", DROP COLUMN "fixed_to";
ALTER TABLE "account_order_preferences" ADD COLUMN "fixed_driver_id" text;--> statement-breakpoint
ALTER TABLE "account_order_preferences" ADD COLUMN "fixed_from" smallint;--> statement-breakpoint
ALTER TABLE "account_order_preferences" ADD COLUMN "fixed_to" smallint;--> statement-breakpoint
ALTER TABLE "account_order_preferences" ADD CONSTRAINT "account_order_preferences_fixed_hours_valid" CHECK ("fixed_driver_id" IS NULL OR ("fixed_from" BETWEEN 0 AND 1439 AND "fixed_to" BETWEEN 0 AND 1439 AND "fixed_from" <> "fixed_to"));
