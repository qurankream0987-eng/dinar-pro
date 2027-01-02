-- Jassim Partner Network registry (2026-12-31, item 5): one row of registry facts per partner. A row is
-- either a Connect partner, a company or driver in Jassim's drivers system, or a brand only LISTED by the
-- owner with its official address (no partner record, never more than LISTED). The partner's LEVEL is never
-- stored: it is read from evidence each time. Read and written only with DINAR_PARTNER_REGISTRY=true.
-- Additive only: one new table. Rollback: DROP TABLE "partner_registry_entries";
CREATE TABLE "partner_registry_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"market_id" text NOT NULL,
	"partner_id" text,
	"driver_profile_id" text,
	"display_name" text,
	"official_url" text,
	"service_kinds" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"order_types" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"areas" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"policies" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"listing_status" text DEFAULT 'ACTIVE' NOT NULL,
	"ride_status" text DEFAULT 'NOT_DECLARED' NOT NULL,
	"ride_licence_ref" text,
	"ride_insurance_ref" text,
	"ride_reviewed_by" text,
	"ride_reviewed_at" timestamp with time zone,
	"created_by" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "partner_registry_one_subject" CHECK (num_nonnulls("partner_registry_entries"."partner_id", "partner_registry_entries"."driver_profile_id") <= 1),
	CONSTRAINT "partner_registry_listed_valid" CHECK ("partner_registry_entries"."partner_id" IS NOT NULL OR "partner_registry_entries"."driver_profile_id" IS NOT NULL OR ("partner_registry_entries"."display_name" IS NOT NULL AND "partner_registry_entries"."official_url" IS NOT NULL)),
	CONSTRAINT "partner_registry_url_valid" CHECK ("partner_registry_entries"."official_url" IS NULL OR ("partner_registry_entries"."official_url" LIKE 'https://%' AND char_length("partner_registry_entries"."official_url") <= 300)),
	CONSTRAINT "partner_registry_name_valid" CHECK ("partner_registry_entries"."display_name" IS NULL OR char_length("partner_registry_entries"."display_name") BETWEEN 1 AND 80),
	CONSTRAINT "partner_registry_lists_valid" CHECK (jsonb_typeof("partner_registry_entries"."service_kinds") = 'array' AND jsonb_array_length("partner_registry_entries"."service_kinds") <= 10 AND jsonb_typeof("partner_registry_entries"."order_types") = 'array' AND jsonb_array_length("partner_registry_entries"."order_types") <= 12 AND jsonb_typeof("partner_registry_entries"."areas") = 'array' AND jsonb_array_length("partner_registry_entries"."areas") <= 20 AND jsonb_typeof("partner_registry_entries"."policies") = 'object'),
	CONSTRAINT "partner_registry_listing_status_valid" CHECK ("partner_registry_entries"."listing_status" IN ('ACTIVE','HIDDEN')),
	CONSTRAINT "partner_registry_ride_status_valid" CHECK ("partner_registry_entries"."ride_status" IN ('NOT_DECLARED','PENDING','VERIFIED','REJECTED','SUSPENDED')),
	CONSTRAINT "partner_registry_ride_verified_valid" CHECK ("partner_registry_entries"."ride_status" <> 'VERIFIED' OR ("partner_registry_entries"."ride_licence_ref" IS NOT NULL AND "partner_registry_entries"."ride_insurance_ref" IS NOT NULL AND "partner_registry_entries"."ride_reviewed_by" IS NOT NULL AND "partner_registry_entries"."ride_reviewed_at" IS NOT NULL)),
	CONSTRAINT "partner_registry_revision_positive" CHECK ("partner_registry_entries"."revision" >= 1)
);
--> statement-breakpoint
ALTER TABLE "partner_registry_entries" ADD CONSTRAINT "partner_registry_entries_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partner_registry_entries" ADD CONSTRAINT "partner_registry_entries_partner_id_connect_partners_id_fk" FOREIGN KEY ("partner_id") REFERENCES "public"."connect_partners"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partner_registry_entries" ADD CONSTRAINT "partner_registry_entries_driver_profile_id_driver_profiles_id_fk" FOREIGN KEY ("driver_profile_id") REFERENCES "public"."driver_profiles"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partner_registry_entries" ADD CONSTRAINT "partner_registry_entries_ride_reviewed_by_users_id_fk" FOREIGN KEY ("ride_reviewed_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "partner_registry_entries" ADD CONSTRAINT "partner_registry_entries_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "partner_registry_partner_unique" ON "partner_registry_entries" USING btree ("partner_id") WHERE "partner_registry_entries"."partner_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX "partner_registry_driver_unique" ON "partner_registry_entries" USING btree ("driver_profile_id") WHERE "partner_registry_entries"."driver_profile_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX "partner_registry_market_idx" ON "partner_registry_entries" USING btree ("market_id","listing_status");
