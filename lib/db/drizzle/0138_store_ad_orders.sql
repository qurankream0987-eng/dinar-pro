-- An order placed through a store's ad (2026-12-28, owner approval): which order came from which store ad.
-- CONVERSION carries the order id only. IDENTIFIED ties a visitor's own earlier click to the account they
-- then opened, as a one-way key; it is never counted as a click. The check only gains values.
-- Rollback: restore the previous check once no row uses the new values, then drop the column.
ALTER TABLE "store_promotion_events" ADD COLUMN "order_id" text;--> statement-breakpoint
ALTER TABLE "store_promotion_events" DROP CONSTRAINT "store_promotion_events_event_valid";--> statement-breakpoint
ALTER TABLE "store_promotion_events" ADD CONSTRAINT "store_promotion_events_event_valid" CHECK ("event_type" IN ('IMPRESSION', 'ENGAGEMENT', 'IDENTIFIED', 'CONVERSION'));--> statement-breakpoint
ALTER TABLE "store_promotion_events" ADD CONSTRAINT "store_promotion_events_order_valid" CHECK (("event_type" = 'CONVERSION') = ("order_id" IS NOT NULL));
