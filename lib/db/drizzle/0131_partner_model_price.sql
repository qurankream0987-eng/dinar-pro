-- Partner model price (2026-12-24, DINAR_AI_PARTNER_MODEL): the published Workers AI price of DeepSeek V4.1 Flash.
-- Without a price row the spend guard leaves the model out. Workers AI lists no cache-write rate, so both are the
-- ordinary input rate. A price an admin already entered for this model is kept. Data only, one row.
-- Rollback: UPDATE "ai_model_prices" SET "effective_to" = now() WHERE "id" = 'published-cf-deepseek-v4.1-flash-1214';
INSERT INTO "ai_model_prices" ("id", "provider", "model", "version", "currency_code", "input_per_million_micros", "output_per_million_micros", "cached_input_per_million_micros", "cache_write_input_per_million_micros", "cache_write_12h_input_per_million_micros", "source", "source_reference", "effective_from")
SELECT 'published-cf-deepseek-v4.1-flash-1214', 'OPENAI_COMPATIBLE', '@cf/deepseek-ai/deepseek-v4.1-flash-1214', 1, 'USD', 300000, 1200000, 6000, 300000, 300000, 'PROVIDER_PUBLISHED', 'https://developers.cloudflare.com/workers-ai/platform/pricing/ (read 2026-12-24)', now()
WHERE NOT EXISTS (SELECT 1 FROM "ai_model_prices" WHERE "provider" = 'OPENAI_COMPATIBLE' AND "model" = '@cf/deepseek-ai/deepseek-v4.1-flash-1214');
