-- «جاسم ادفع» (2026-12-26, DINAR_JASSIM_PAY): the provider's reference to one card an account chose to save (never a
-- card number), and one row per checkout charged to it so the same purchase is never charged twice. Additive.
-- Rollback: DROP TABLE "account_card_charges"; DROP TABLE "account_saved_cards";
CREATE TABLE "account_saved_cards" (
	"user_id" text PRIMARY KEY NOT NULL,
	"provider_key" text NOT NULL,
	"setup_checkout_id" text NOT NULL,
	"member_id" text,
	"payment_method_id" text,
	"brand" text,
	"last4" text,
	"saved_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_saved_cards_complete" CHECK (("payment_method_id" IS NULL) = ("member_id" IS NULL) AND ("payment_method_id" IS NULL) = ("saved_at" IS NULL)),
	CONSTRAINT "account_saved_cards_last4_valid" CHECK ("last4" IS NULL OR "last4" ~ '^[0-9]{4}$')
);--> statement-breakpoint
CREATE TABLE "account_card_charges" (
	"checkout_id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"provider_key" text NOT NULL,
	"payment_method_id" text NOT NULL,
	"payment_id" text,
	"metadata" jsonb NOT NULL,
	"state" text DEFAULT 'SENT' NOT NULL,
	"attempt" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_card_charges_state_valid" CHECK ("state" IN ('SENT','DECLINED'))
);--> statement-breakpoint
ALTER TABLE "account_saved_cards" ADD CONSTRAINT "account_saved_cards_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_card_charges" ADD CONSTRAINT "account_card_charges_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "account_card_charges_payment_idx" ON "account_card_charges" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "account_card_charges_user_idx" ON "account_card_charges" USING btree ("user_id");
