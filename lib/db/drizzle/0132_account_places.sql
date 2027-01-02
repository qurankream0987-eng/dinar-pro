-- My place (2026-12-24, DINAR_MY_PLACE): one consented place per account, about one kilometre precise, no history,
-- and the name of a delivery company registered through the driver profile. Additive.
-- Rollback: ALTER TABLE "driver_profiles" DROP COLUMN "company_name"; DROP TABLE "account_places";
CREATE TABLE "account_places" (
	"user_id" text PRIMARY KEY NOT NULL,
	"lat" double precision NOT NULL,
	"lng" double precision NOT NULL,
	"area" text DEFAULT '' NOT NULL,
	"city" text DEFAULT '' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_places_point_valid" CHECK ("lat" BETWEEN -90 AND 90 AND "lng" BETWEEN -180 AND 180)
);--> statement-breakpoint
ALTER TABLE "account_places" ADD CONSTRAINT "account_places_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD COLUMN "company_name" text;
