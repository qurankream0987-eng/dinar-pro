-- Batch 1 (2026-12-19): listing views, requests for quotes and the services request board.
-- Additive only: five new tables with their keys, checks and indexes; no existing row or table
-- changes. Views store a salted viewer hash per listing and day, never an account id.
-- Rollback: DROP TABLE "service_request_responses", "service_requests", "rfq_recipients", "rfqs",
-- "listing_view_days".
CREATE TABLE "listing_view_days" (
	"listing_id" text NOT NULL,
	"day" date NOT NULL,
	"viewer_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "listing_view_days_listing_id_day_viewer_key_pk" PRIMARY KEY("listing_id","day","viewer_key"),
	CONSTRAINT "listing_view_days_viewer_key_valid" CHECK (char_length("listing_view_days"."viewer_key") BETWEEN 16 AND 64)
);
--> statement-breakpoint
CREATE TABLE "rfq_recipients" (
	"id" text PRIMARY KEY NOT NULL,
	"rfq_id" text NOT NULL,
	"seller_id" text NOT NULL,
	"listing_id" text,
	"status" text NOT NULL,
	"currency_code" text NOT NULL,
	"minor_unit_scale" integer NOT NULL,
	"quote_unit_price_minor" integer,
	"quote_quantity" integer,
	"quote_note" text,
	"quote_valid_until" timestamp with time zone,
	"responded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rfq_recipients_status_valid" CHECK ("rfq_recipients"."status" IN ('PENDING', 'QUOTED', 'DECLINED')),
	CONSTRAINT "rfq_recipients_quote_consistent" CHECK (("rfq_recipients"."status" = 'QUOTED') = ("rfq_recipients"."quote_unit_price_minor" IS NOT NULL AND "rfq_recipients"."quote_unit_price_minor" >= 1 AND "rfq_recipients"."quote_quantity" IS NOT NULL AND "rfq_recipients"."quote_quantity" >= 1)),
	CONSTRAINT "rfq_recipients_responded_consistent" CHECK (("rfq_recipients"."status" = 'PENDING') = ("rfq_recipients"."responded_at" IS NULL)),
	CONSTRAINT "rfq_recipients_note_valid" CHECK ("rfq_recipients"."quote_note" IS NULL OR char_length("rfq_recipients"."quote_note") <= 500)
);
--> statement-breakpoint
CREATE TABLE "rfqs" (
	"id" text PRIMARY KEY NOT NULL,
	"buyer_id" text NOT NULL,
	"market_id" text NOT NULL,
	"title" text NOT NULL,
	"details" text NOT NULL,
	"quantity" integer NOT NULL,
	"status" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "rfqs_status_valid" CHECK ("rfqs"."status" IN ('OPEN', 'CLOSED')),
	CONSTRAINT "rfqs_quantity_valid" CHECK ("rfqs"."quantity" BETWEEN 1 AND 100000),
	CONSTRAINT "rfqs_text_valid" CHECK (char_length("rfqs"."title") BETWEEN 3 AND 120 AND char_length("rfqs"."details") BETWEEN 1 AND 2000)
);
--> statement-breakpoint
CREATE TABLE "service_request_responses" (
	"id" text PRIMARY KEY NOT NULL,
	"request_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"message" text NOT NULL,
	"price_minor" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_request_responses_message_valid" CHECK (char_length("service_request_responses"."message") BETWEEN 1 AND 1000),
	CONSTRAINT "service_request_responses_price_valid" CHECK ("service_request_responses"."price_minor" IS NULL OR "service_request_responses"."price_minor" >= 1)
);
--> statement-breakpoint
CREATE TABLE "service_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"requester_id" text NOT NULL,
	"market_id" text NOT NULL,
	"category_id" text NOT NULL,
	"title" text NOT NULL,
	"details" text NOT NULL,
	"city" text,
	"area" text,
	"currency_code" text NOT NULL,
	"minor_unit_scale" integer NOT NULL,
	"budget_minor" integer,
	"status" text NOT NULL,
	"selected_provider_id" text,
	"contact_shared_at" timestamp with time zone,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_requests_selection_consistent" CHECK ("service_requests"."selected_provider_id" IS NULL OR "service_requests"."status" = 'CLOSED'),
	CONSTRAINT "service_requests_contact_needs_selection" CHECK ("service_requests"."contact_shared_at" IS NULL OR "service_requests"."selected_provider_id" IS NOT NULL),
	CONSTRAINT "service_requests_status_valid" CHECK ("service_requests"."status" IN ('OPEN', 'CLOSED')),
	CONSTRAINT "service_requests_budget_valid" CHECK ("service_requests"."budget_minor" IS NULL OR "service_requests"."budget_minor" >= 1),
	CONSTRAINT "service_requests_text_valid" CHECK (char_length("service_requests"."title") BETWEEN 3 AND 120 AND char_length("service_requests"."details") BETWEEN 1 AND 2000)
);
--> statement-breakpoint
ALTER TABLE "listing_view_days" ADD CONSTRAINT "listing_view_days_listing_id_offers_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."offers"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "rfq_recipients" ADD CONSTRAINT "rfq_recipients_rfq_id_rfqs_id_fk" FOREIGN KEY ("rfq_id") REFERENCES "public"."rfqs"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "rfq_recipients" ADD CONSTRAINT "rfq_recipients_seller_id_users_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "rfq_recipients" ADD CONSTRAINT "rfq_recipients_listing_id_offers_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."offers"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "rfqs" ADD CONSTRAINT "rfqs_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "rfqs" ADD CONSTRAINT "rfqs_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "service_request_responses" ADD CONSTRAINT "service_request_responses_request_id_service_requests_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."service_requests"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "service_request_responses" ADD CONSTRAINT "service_request_responses_provider_id_users_id_fk" FOREIGN KEY ("provider_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_requester_id_users_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_selected_provider_id_users_id_fk" FOREIGN KEY ("selected_provider_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "service_requests" ADD CONSTRAINT "service_requests_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "listing_view_days_listing_day_idx" ON "listing_view_days" USING btree ("listing_id","day");
--> statement-breakpoint
CREATE UNIQUE INDEX "rfq_recipients_one_per_seller" ON "rfq_recipients" USING btree ("rfq_id","seller_id");
--> statement-breakpoint
CREATE INDEX "rfq_recipients_seller_idx" ON "rfq_recipients" USING btree ("seller_id","created_at");
--> statement-breakpoint
CREATE INDEX "rfqs_buyer_idx" ON "rfqs" USING btree ("buyer_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "service_request_responses_one_per_provider" ON "service_request_responses" USING btree ("request_id","provider_id");
--> statement-breakpoint
CREATE INDEX "service_request_responses_provider_idx" ON "service_request_responses" USING btree ("provider_id","created_at");
--> statement-breakpoint
CREATE INDEX "service_requests_board_idx" ON "service_requests" USING btree ("market_id","status","created_at");
--> statement-breakpoint
CREATE INDEX "service_requests_requester_idx" ON "service_requests" USING btree ("requester_id","created_at");
