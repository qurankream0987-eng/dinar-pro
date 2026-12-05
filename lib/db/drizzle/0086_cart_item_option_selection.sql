-- 1B (product options): a cart line carries the buyer's chosen option values.
-- Additive only. Option definitions live in offers.data.options (no new table); orders keep their
-- option snapshot in orders.data.items / order_items.data, already immutable after creation (0056).
-- Existing rows become "no options" (selection_key = ''), so the new unique index cannot conflict,
-- and code that inserts without these columns keeps working (constant defaults, no table rewrite).
ALTER TABLE "cart_items" ADD COLUMN IF NOT EXISTS "selection" jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint
ALTER TABLE "cart_items" ADD COLUMN IF NOT EXISTS "selection_key" text NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_selection_valid" CHECK (
  jsonb_typeof("selection") = 'array'
  AND jsonb_array_length("selection") <= 64
  AND char_length("selection_key") <= 2000
  AND (("selection_key" = '') = (jsonb_array_length("selection") = 0))
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "cart_offer_selection_unique" ON "cart_items" USING btree ("cart_id","offer_id","selection_key");
--> statement-breakpoint
DROP INDEX IF EXISTS "cart_offer_unique";
