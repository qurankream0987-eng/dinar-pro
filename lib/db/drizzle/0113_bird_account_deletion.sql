-- Jassim Bird (2026-12-18): what happens to Bird records when an account is deleted. A winner's
-- shared number (and every number shared with a deleted advertiser) is erased with its own reason,
-- and a round still open for a deleted player is closed with its own reason. Only two allowed-value
-- lists grow; existing rows all hold values that were already allowed. No row changes.
-- Rollback: UPDATE the rows holding 'ACCOUNT_DELETED' to 'WITHDRAWN' (contacts) and 'DISMISSED'
-- (rounds), then restore the two checks without 'ACCOUNT_DELETED'.
ALTER TABLE "bird_reward_contacts" DROP CONSTRAINT IF EXISTS "bird_reward_contacts_reason_valid";
ALTER TABLE "bird_reward_contacts" ADD CONSTRAINT "bird_reward_contacts_reason_valid" CHECK ("erase_reason" IS NULL OR "erase_reason" IN ('WITHDRAWN', 'REDEEMED', 'EXPIRED', 'ACCOUNT_DELETED'));
ALTER TABLE "bird_exposures" DROP CONSTRAINT IF EXISTS "bird_exposures_end_reason_valid";
ALTER TABLE "bird_exposures" ADD CONSTRAINT "bird_exposures_end_reason_valid" CHECK ("end_reason" IS NULL OR "end_reason" IN ('WRONG_ANSWER', 'WON', 'DISMISSED', 'EXPIRED', 'STAGE_COMPLETE', 'SOLD_OUT', 'NO_ATTEMPTS', 'CAMPAIGN_ENDED', 'ACCOUNT_DELETED'));
