-- Direct orders with fewer manual steps (2026-12-26, DINAR_DIRECT_ORDERS): what an account chose to keep for its next
-- order (address, phone, payment), and a seller's standing choice to accept orders automatically. Additive.
-- Rollback: DROP TABLE "account_order_preferences";
CREATE TABLE "account_order_preferences" (
	"user_id" text PRIMARY KEY NOT NULL,
	"city" text,
	"area" text,
	"details" text,
	"phone" text,
	"payment_method" text,
	"buyer_saved_at" timestamp with time zone,
	"auto_accept" boolean DEFAULT false NOT NULL,
	"auto_accept_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_order_preferences_method_valid" CHECK ("payment_method" IS NULL OR "payment_method" IN ('CASH_IN_PERSON','CLIQ'))
);--> statement-breakpoint
ALTER TABLE "account_order_preferences" ADD CONSTRAINT "account_order_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;
