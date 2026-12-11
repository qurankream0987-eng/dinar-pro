/**
 * Dev/test seed for the Jassim Ads placement catalog (CLI wrapper).
 *
 * The cells and every guard live in src/lib/ads/approved-catalog.ts: production refusal,
 * DINAR_DEV_SEED=1, JOD-only, insert-only.
 *
 * Usage (from artifacts/api-server; the workspace's tsx resolves @workspace/db's directory imports,
 * which plain `node --experimental-strip-types` cannot):
 *   DINAR_DEV_SEED=1 ../../scripts/node_modules/.bin/tsx src/scripts/seed-dev-ad-catalog.ts --market=JO
 */
import { pool } from "@workspace/db";
import { seedApprovedAdCatalog } from "../lib/ads/approved-catalog";

const marketCode = process.argv.find((arg) => arg.startsWith("--market="))?.split("=")[1] ?? "JO";
try {
  console.log(JSON.stringify(await seedApprovedAdCatalog({ marketCode }), null, 2));
} finally {
  await pool.end();
}
