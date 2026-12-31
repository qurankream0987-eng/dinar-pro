-- Jassim's one delivery standard (2026-12-31, delivery phase 1): every carrier's word about a delivery, in one
-- vocabulary, as an append-only log beside order_deliveries. The row stays the authority for whether a delivery
-- is open; this log is what happened, who said it and when. Written only with DINAR_DELIVERY_STANDARD=true.
-- Additive only: one new table and its append-only guard. Rollback: DROP TABLE "delivery_events";
-- DROP FUNCTION delivery_events_append_only();
CREATE TABLE "delivery_events" (
	"id" text PRIMARY KEY NOT NULL,
	"delivery_id" text NOT NULL,
	"order_id" text NOT NULL,
	"market_id" text NOT NULL,
	"status" text NOT NULL,
	"source" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"provider_status" text,
	"reason" text,
	"observed_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_events_status_valid" CHECK ("delivery_events"."status" IN ('REQUESTED','ACCEPTED','PICKED_UP','IN_TRANSIT','DELIVERED','DECLINED','EXPIRED','CANCELLED','FAILED')),
	CONSTRAINT "delivery_events_source_valid" CHECK ("delivery_events"."source" IN ('REQUEST','CARRIER_API','CARRIER_WEBHOOK','CARRIER_LINK','DRIVER','BUYER_CODE','PARTY','SYSTEM')),
	CONSTRAINT "delivery_events_reason_valid" CHECK ("delivery_events"."reason" IS NULL OR ("delivery_events"."status" = 'FAILED' AND "delivery_events"."reason" IN ('BUYER_UNAVAILABLE','ADDRESS_UNREACHABLE','ITEM_ISSUE','CARRIER_UNABLE','OTHER'))),
	CONSTRAINT "delivery_events_text_lengths" CHECK (char_length("delivery_events"."dedupe_key") BETWEEN 1 AND 160 AND ("delivery_events"."provider_status" IS NULL OR char_length("delivery_events"."provider_status") <= 80))
);
--> statement-breakpoint
ALTER TABLE "delivery_events" ADD CONSTRAINT "delivery_events_delivery_id_order_deliveries_id_fk" FOREIGN KEY ("delivery_id") REFERENCES "public"."order_deliveries"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "delivery_events" ADD CONSTRAINT "delivery_events_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_events_dedupe_unique" ON "delivery_events" USING btree ("delivery_id","dedupe_key");
--> statement-breakpoint
CREATE INDEX "delivery_events_order_idx" ON "delivery_events" USING btree ("order_id","observed_at");
--> statement-breakpoint
CREATE OR REPLACE FUNCTION delivery_events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'delivery_events is append-only' USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER delivery_events_append_only_row
BEFORE UPDATE OR DELETE ON "delivery_events"
FOR EACH ROW EXECUTE FUNCTION delivery_events_append_only();
--> statement-breakpoint
CREATE TRIGGER delivery_events_append_only_truncate
BEFORE TRUNCATE ON "delivery_events"
FOR EACH STATEMENT EXECUTE FUNCTION delivery_events_append_only();
