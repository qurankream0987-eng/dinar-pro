-- Paid extras (2026-12-24, owner approval): a one-time purchase (a voice top-up, or more listings) and what
-- it still gives. account_media_usage_daily also counts published listings, and how many of a day's units
-- came from an extra rather than the plan. Additive; the kind check only gains a value.
-- Rollback: DROP TABLE "account_extra_grants", "account_extra_purchases"; the column and check may stay.
CREATE TABLE "account_extra_purchases" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"market_id" text NOT NULL,
	"product" text NOT NULL,
	"price_minor" integer NOT NULL,
	"currency_code" text NOT NULL,
	"minor_unit_scale" integer NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"provider_key" text NOT NULL,
	"provider_checkout_id" text,
	"paid_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_extra_purchases_product_valid" CHECK ("product" IN ('VOICE_TOPUP','EXTRA_LISTINGS')),
	CONSTRAINT "account_extra_purchases_status_valid" CHECK ("status" IN ('PENDING','PAID','REFUNDED','DISPUTED')),
	CONSTRAINT "account_extra_purchases_price_valid" CHECK ("price_minor" > 0 AND "minor_unit_scale" BETWEEN 0 AND 3)
);--> statement-breakpoint
ALTER TABLE "account_extra_purchases" ADD CONSTRAINT "account_extra_purchases_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_extra_purchases" ADD CONSTRAINT "account_extra_purchases_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_extra_purchases_user_idx" ON "account_extra_purchases" USING btree ("user_id","product","status");--> statement-breakpoint
CREATE TABLE "account_extra_grants" (
	"purchase_id" text NOT NULL,
	"kind" text NOT NULL,
	"user_id" text NOT NULL,
	"units" integer NOT NULL,
	"used" integer DEFAULT 0 NOT NULL,
	"valid_until" timestamp with time zone NOT NULL,
	CONSTRAINT "account_extra_grants_pk" PRIMARY KEY("purchase_id","kind"),
	CONSTRAINT "account_extra_grants_kind_valid" CHECK ("kind" IN ('CALL_SECONDS','VOICE_MESSAGES','READ_ALOUD_CHARS','WEB_SEARCHES','LISTINGS')),
	CONSTRAINT "account_extra_grants_counts_valid" CHECK ("units" >= 0 AND "used" >= 0 AND "used" <= "units")
);--> statement-breakpoint
ALTER TABLE "account_extra_grants" ADD CONSTRAINT "account_extra_grants_purchase_id_account_extra_purchases_id_fk" FOREIGN KEY ("purchase_id") REFERENCES "public"."account_extra_purchases"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_extra_grants" ADD CONSTRAINT "account_extra_grants_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_extra_grants_user_idx" ON "account_extra_grants" USING btree ("user_id","kind","valid_until");--> statement-breakpoint
ALTER TABLE "account_media_usage_daily" ADD COLUMN "extra_units" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "account_media_usage_daily" ADD CONSTRAINT "account_media_usage_daily_extra_valid" CHECK ("extra_units" >= 0 AND "extra_units" <= "units");--> statement-breakpoint
ALTER TABLE "account_media_usage_daily" DROP CONSTRAINT "account_media_usage_daily_kind_valid";--> statement-breakpoint
ALTER TABLE "account_media_usage_daily" ADD CONSTRAINT "account_media_usage_daily_kind_valid" CHECK ("kind" IN ('CALL_SECONDS','VOICE_MESSAGES','READ_ALOUD_CHARS','WEB_SEARCHES','LISTINGS'));
