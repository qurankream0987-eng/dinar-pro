-- How a driver works (2027-01-01, item 7, DINAR_DRIVER_WORK): the kinds of goods they carry, working only inside
-- their own areas, a temporary "heading back to" area so a job on their way reaches them, and the time they
-- declared holding a valid licence and insurance (no document number is kept; the admin checks the papers).
-- Additive. Rollback: ALTER TABLE "driver_profiles" DROP COLUMN "shipment_types", DROP COLUMN "zone_only", DROP COLUMN "heading_area", DROP COLUMN "heading_until", DROP COLUMN "documents_declared_at";
ALTER TABLE "driver_profiles" ADD COLUMN "shipment_types" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD COLUMN "zone_only" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD COLUMN "heading_area" text;--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD COLUMN "heading_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD COLUMN "documents_declared_at" timestamp with time zone;
