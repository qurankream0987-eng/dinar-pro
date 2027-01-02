-- «روح بِع لي» for a whole store (2026-12-26, owner approval): two more one-time products. The check only gains values.
-- Rollback: restore the previous check once no row uses the new products.
ALTER TABLE "account_extra_purchases" DROP CONSTRAINT "account_extra_purchases_product_valid";--> statement-breakpoint
ALTER TABLE "account_extra_purchases" ADD CONSTRAINT "account_extra_purchases_product_valid" CHECK ("product" IN ('VOICE_TOPUP','EXTRA_LISTINGS','SALES_STORE_WEEK','SALES_STORE_MONTH'));
