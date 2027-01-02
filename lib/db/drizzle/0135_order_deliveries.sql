-- Delivery inside a direct order (2026-12-26, DINAR_DIRECT_ORDERS): one row per delivery asked of an independent
-- driver, a company without a system (its link) or a company's own system. The fee is between the parties and the
-- carrier; the address is cleared when the order ends. Also a delivery company's licence number. Additive.
-- Rollback: DROP TABLE "order_deliveries"; ALTER TABLE "driver_profiles" DROP COLUMN "company_licence";
CREATE TABLE "order_deliveries" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"market_id" text NOT NULL,
	"kind" text NOT NULL,
	"driver_id" text,
	"partner_id" text,
	"integration_id" text,
	"manual_request_id" text,
	"receipt" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"carrier_name" text NOT NULL,
	"requested_by" text NOT NULL,
	"payer" text NOT NULL,
	"fee_note" text,
	"status" text DEFAULT 'REQUESTED' NOT NULL,
	"pickup" jsonb NOT NULL,
	"dropoff" jsonb NOT NULL,
	"synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "order_deliveries_kind_valid" CHECK (("kind" = 'DRIVER' AND "driver_id" IS NOT NULL) OR ("kind" IN ('LINK','SYSTEM') AND "partner_id" IS NOT NULL)),
	CONSTRAINT "order_deliveries_payer_valid" CHECK ("payer" IN ('BUYER','SELLER')),
	CONSTRAINT "order_deliveries_status_valid" CHECK ("status" IN ('REQUESTED','ACCEPTED','ON_THE_WAY','DELIVERED','DECLINED','EXPIRED','CANCELLED'))
);--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD COLUMN "company_licence" text;--> statement-breakpoint
ALTER TABLE "order_deliveries" ADD CONSTRAINT "order_deliveries_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_deliveries" ADD CONSTRAINT "order_deliveries_driver_id_users_id_fk" FOREIGN KEY ("driver_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_deliveries" ADD CONSTRAINT "order_deliveries_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "order_deliveries_one_open_per_order" ON "order_deliveries" USING btree ("order_id") WHERE "status" IN ('REQUESTED','ACCEPTED','ON_THE_WAY');--> statement-breakpoint
CREATE INDEX "order_deliveries_order_idx" ON "order_deliveries" USING btree ("order_id","created_at");--> statement-breakpoint
CREATE INDEX "order_deliveries_driver_idx" ON "order_deliveries" USING btree ("driver_id","status");--> statement-breakpoint
CREATE INDEX "order_deliveries_request_idx" ON "order_deliveries" USING btree ("manual_request_id");
