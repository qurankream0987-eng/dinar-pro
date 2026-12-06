-- Core readiness (contact-first release). Additive only; 0080–0087 untouched (0087 is reserved by the
-- PDF catalog branch, so this file is 0088 and its journal "when" sorts after 0087).
--   1. business_profiles.photos: the business's own stored photos (object paths), so a published
--      business card always has a real image. Existing rows become [] (not publishable until a photo
--      is added; nothing is changed or fabricated for them).
--   2. driver_profiles public contact: a number the driver consented to show to buyers, its consent
--      time, and the driver's own declared delivery price note. All nullable; no dispatch or tracking.
--   3. sale_reports: the lightweight «هل اشتريت؟ / هل بعت؟» answers of the two parties of one
--      contact, recorded separately. Not an order, not a payment, not proof of delivery.
ALTER TABLE "business_profiles" ADD COLUMN IF NOT EXISTS "photos" jsonb NOT NULL DEFAULT '[]'::jsonb;
--> statement-breakpoint
ALTER TABLE "business_profiles" ADD CONSTRAINT "business_profiles_photos_valid" CHECK (
  jsonb_typeof("photos") = 'array' AND jsonb_array_length("photos") <= 6
);
--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD COLUMN IF NOT EXISTS "public_phone" text;
--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD COLUMN IF NOT EXISTS "public_phone_consent_at" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD COLUMN IF NOT EXISTS "delivery_price_note" text;
--> statement-breakpoint
ALTER TABLE "driver_profiles" ADD CONSTRAINT "driver_profiles_public_phone_valid" CHECK (
  ("public_phone" IS NULL) = ("public_phone_consent_at" IS NULL)
  AND ("public_phone" IS NULL OR "public_phone" ~ '^\+[1-9][0-9]{6,14}$')
  AND ("delivery_price_note" IS NULL OR char_length(btrim("delivery_price_note")) BETWEEN 1 AND 200)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "sale_reports" (
  "id" text PRIMARY KEY NOT NULL,
  "listing_id" text NOT NULL REFERENCES "offers"("id"),
  "market_id" text NOT NULL REFERENCES "markets"("id"),
  "buyer_id" text NOT NULL REFERENCES "users"("id"),
  "seller_id" text NOT NULL REFERENCES "users"("id"),
  "source" text NOT NULL,
  "buyer_answer" text,
  "buyer_answered_at" timestamp with time zone,
  "seller_answer" text,
  "seller_answered_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "sale_reports_parties_distinct" CHECK ("buyer_id" <> "seller_id"),
  CONSTRAINT "sale_reports_source_valid" CHECK ("source" IN ('CONTACT_REVEAL', 'INQUIRY')),
  CONSTRAINT "sale_reports_answers_valid" CHECK (
    ("buyer_answer" IS NULL OR "buyer_answer" IN ('YES', 'NO'))
    AND ("seller_answer" IS NULL OR "seller_answer" IN ('YES', 'NO'))
    AND (("buyer_answer" IS NULL) = ("buyer_answered_at" IS NULL))
    AND (("seller_answer" IS NULL) = ("seller_answered_at" IS NULL))
  )
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "sale_reports_listing_buyer_unique" ON "sale_reports" USING btree ("listing_id","buyer_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sale_reports_seller_idx" ON "sale_reports" USING btree ("seller_id","created_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "sale_reports_buyer_idx" ON "sale_reports" USING btree ("buyer_id","created_at");
