-- Consolidated deal terms (P2, owner approval 04/12): one versioned record of what buyer and seller
-- agreed for an order — items, final price, handover method, place, time and the directly agreed
-- payment method — approved explicitly by both parties. JassimAI records the agreement only; money
-- never passes through it (no balance, escrow, payout or payment processing here).
-- Additive only: one new table; nothing existing is changed.
-- * A version's terms never change after insert (trigger). A material change is a new version:
--   the previous open one becomes SUPERSEDED and both approvals start empty again.
-- * At most one open (PROPOSED or AGREED) version per order. AGREED needs both approvals.
-- * Rows are never deleted.
CREATE TABLE "deal_terms_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"market_id" text NOT NULL,
	"buyer_id" text NOT NULL,
	"seller_id" text NOT NULL,
	"version" integer NOT NULL,
	"terms" jsonb NOT NULL,
	"terms_hash" text NOT NULL,
	"proposed_by_role" text NOT NULL,
	"proposed_by" text NOT NULL,
	"buyer_approved_at" timestamp with time zone,
	"seller_approved_at" timestamp with time zone,
	"status" text NOT NULL,
	"supersedes_id" text,
	"closed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deal_terms_versions_order_version_unique" UNIQUE("order_id","version"),
	CONSTRAINT "deal_terms_versions_status_valid" CHECK ("deal_terms_versions"."status" IN ('PROPOSED', 'AGREED', 'SUPERSEDED', 'CANCELLED')),
	CONSTRAINT "deal_terms_versions_role_valid" CHECK ("deal_terms_versions"."proposed_by_role" IN ('BUYER', 'SELLER')),
	CONSTRAINT "deal_terms_versions_version_positive" CHECK ("deal_terms_versions"."version" >= 1),
	CONSTRAINT "deal_terms_versions_terms_object" CHECK (jsonb_typeof("deal_terms_versions"."terms") = 'object'),
	CONSTRAINT "deal_terms_versions_parties_distinct" CHECK ("deal_terms_versions"."buyer_id" <> "deal_terms_versions"."seller_id"),
	CONSTRAINT "deal_terms_versions_agreed_consistent" CHECK (("deal_terms_versions"."status" = 'AGREED') = ("deal_terms_versions"."status" = 'AGREED' AND "deal_terms_versions"."buyer_approved_at" IS NOT NULL AND "deal_terms_versions"."seller_approved_at" IS NOT NULL)),
	CONSTRAINT "deal_terms_versions_closed_consistent" CHECK (("deal_terms_versions"."status" IN ('SUPERSEDED', 'CANCELLED')) = ("deal_terms_versions"."closed_at" IS NOT NULL))
);
--> statement-breakpoint
ALTER TABLE "deal_terms_versions" ADD CONSTRAINT "deal_terms_versions_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "deal_terms_versions" ADD CONSTRAINT "deal_terms_versions_market_id_markets_id_fk" FOREIGN KEY ("market_id") REFERENCES "public"."markets"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "deal_terms_versions" ADD CONSTRAINT "deal_terms_versions_buyer_id_users_id_fk" FOREIGN KEY ("buyer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "deal_terms_versions" ADD CONSTRAINT "deal_terms_versions_seller_id_users_id_fk" FOREIGN KEY ("seller_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "deal_terms_versions" ADD CONSTRAINT "deal_terms_versions_supersedes_fk" FOREIGN KEY ("supersedes_id") REFERENCES "public"."deal_terms_versions"("id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "deal_terms_versions_one_open_per_order" ON "deal_terms_versions" USING btree ("order_id") WHERE "deal_terms_versions"."status" IN ('PROPOSED', 'AGREED');
--> statement-breakpoint
CREATE INDEX "deal_terms_versions_buyer_idx" ON "deal_terms_versions" USING btree ("buyer_id","updated_at");
--> statement-breakpoint
CREATE INDEX "deal_terms_versions_seller_idx" ON "deal_terms_versions" USING btree ("seller_id","updated_at");
--> statement-breakpoint
CREATE FUNCTION reject_deal_terms_rewrite() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'deal_terms_versions rows are never deleted';
  END IF;
  IF NEW.terms IS DISTINCT FROM OLD.terms OR NEW.terms_hash IS DISTINCT FROM OLD.terms_hash
     OR NEW.version IS DISTINCT FROM OLD.version OR NEW.order_id IS DISTINCT FROM OLD.order_id
     OR NEW.buyer_id IS DISTINCT FROM OLD.buyer_id OR NEW.seller_id IS DISTINCT FROM OLD.seller_id
     OR NEW.proposed_by IS DISTINCT FROM OLD.proposed_by THEN
    RAISE EXCEPTION 'deal terms of a version never change; propose a new version';
  END IF;
  IF OLD.status IN ('SUPERSEDED', 'CANCELLED') THEN
    RAISE EXCEPTION 'a closed deal terms version is final';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER deal_terms_versions_no_rewrite
BEFORE UPDATE OR DELETE ON deal_terms_versions
FOR EACH ROW EXECUTE FUNCTION reject_deal_terms_rewrite();
--> statement-breakpoint
CREATE TRIGGER deal_terms_versions_reject_truncate
BEFORE TRUNCATE ON deal_terms_versions
FOR EACH STATEMENT EXECUTE FUNCTION reject_payment_event_mutation();
