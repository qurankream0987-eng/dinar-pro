-- Connect shopping P2 (2026-12-23): a connected store may state the choices it offers for an item
-- (size, colour, …), as it names them, read from its own catalog source like every other field. The
-- person picks one value of each before the store's order tool is asked; nothing is computed here.
-- Additive only: one nullable column. Rollback: ALTER TABLE "connect_offers" DROP COLUMN "options";
ALTER TABLE "connect_offers" ADD COLUMN "options" jsonb;--> statement-breakpoint
ALTER TABLE "connect_offers" ADD CONSTRAINT "connect_offers_options_array" CHECK ("options" IS NULL OR (jsonb_typeof("options") = 'array' AND jsonb_array_length("options") BETWEEN 1 AND 4));
