-- Connect deal payments (2026-12-23, owner decision): an order a buyer confirmed in a connected
-- business's own system can be settled by cash on delivery or the business's own CliQ, through the
-- existing deal payment agreement. Jassim never receives or holds the money. The agreement's subject
-- is a marketplace order or a Connect action confirmation, never both, and at most one agreement each.
-- Additive: two nullable columns, order_id loses NOT NULL only where a Connect subject replaces it.
-- Rollback (only while no Connect agreement exists): DELETE nothing; ALTER TABLE ... DROP COLUMN
-- "connect_confirmation_id" on both tables and restore NOT NULL on "order_id".
ALTER TABLE "deal_payment_agreements" ALTER COLUMN "order_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "deal_payment_agreements" ADD COLUMN "connect_confirmation_id" text;--> statement-breakpoint
ALTER TABLE "deal_payment_agreements" ADD CONSTRAINT "deal_payment_agreements_connect_confirmation_id_fk" FOREIGN KEY ("connect_confirmation_id") REFERENCES "public"."connect_action_confirmations"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deal_payment_agreements" ADD CONSTRAINT "deal_payment_agreements_connect_unique" UNIQUE("connect_confirmation_id");--> statement-breakpoint
ALTER TABLE "deal_payment_agreements" ADD CONSTRAINT "deal_payment_agreements_one_subject" CHECK (("order_id" IS NULL) <> ("connect_confirmation_id" IS NULL));--> statement-breakpoint
ALTER TABLE "deal_payment_events" ALTER COLUMN "order_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "deal_payment_events" ADD COLUMN "connect_confirmation_id" text;--> statement-breakpoint
ALTER TABLE "deal_payment_events" ADD CONSTRAINT "deal_payment_events_one_subject" CHECK (("order_id" IS NULL) <> ("connect_confirmation_id" IS NULL));
