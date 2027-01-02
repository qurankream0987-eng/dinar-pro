-- CV contact (2027-01-01, DINAR_CV_ATTACH): a job seeker may show an email on their job card, next to the
-- contact phone they already could add. Both stay empty until the person presses «اعرض رقمي وبريدي على بطاقتي»;
-- employers see them only on a profile its owner made visible. The login email is never used.
-- Additive. Rollback: ALTER TABLE "candidate_profiles" DROP COLUMN "contact_email";
ALTER TABLE "candidate_profiles" ADD COLUMN IF NOT EXISTS "contact_email" text;
--> statement-breakpoint
ALTER TABLE "candidate_profiles" ADD CONSTRAINT "candidate_profiles_contact_email_shape" CHECK ("contact_email" IS NULL OR ("contact_email" ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' AND length("contact_email") <= 120));
