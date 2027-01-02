-- «جاسم روح بِع لي»: the marketer and the seller (2026-12-26, DINAR_SALES_AGENT). The seller's own limits for one
-- product, and what the service did (no buyer identity and no message text in either table). Additive.
-- Rollback: DROP TABLE "sales_agent_events"; DROP TABLE "listing_sales_rules";
CREATE TABLE "listing_sales_rules" (
	"listing_id" text PRIMARY KEY NOT NULL,
	"seller_id" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"floor_minor" integer,
	"bulk_quantity" integer,
	"bulk_discount_bps" integer,
	"delivery_note" text,
	"notes" text,
	"accept_orders" boolean DEFAULT true NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listing_sales_rules_floor_valid" CHECK ("floor_minor" IS NULL OR "floor_minor" > 0),
	CONSTRAINT "listing_sales_rules_bulk_valid" CHECK (("bulk_quantity" IS NULL) = ("bulk_discount_bps" IS NULL) AND ("bulk_quantity" IS NULL OR ("bulk_quantity" >= 2 AND "bulk_discount_bps" BETWEEN 1 AND 9000)))
);--> statement-breakpoint
CREATE TABLE "sales_agent_events" (
	"id" text PRIMARY KEY NOT NULL,
	"listing_id" text NOT NULL,
	"kind" text NOT NULL,
	"ref" text NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sales_agent_events_kind_valid" CHECK ("kind" IN ('MATCH_SHOWN','QUESTION_ANSWERED','QUESTION_OPEN','OFFER_ACCEPTED','OFFER_COUNTERED','ORDER_ACCEPTED'))
);--> statement-breakpoint
ALTER TABLE "listing_sales_rules" ADD CONSTRAINT "listing_sales_rules_listing_id_offers_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "listing_sales_rules" ADD CONSTRAINT "listing_sales_rules_seller_id_users_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sales_agent_events" ADD CONSTRAINT "sales_agent_events_listing_id_offers_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "sales_agent_events_once" ON "sales_agent_events" USING btree ("listing_id","kind","ref");--> statement-breakpoint
CREATE INDEX "sales_agent_events_ref_idx" ON "sales_agent_events" USING btree ("ref");
