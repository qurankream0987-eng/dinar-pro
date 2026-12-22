/**
 * PR-A2 admin command: the approved promotion prices into a real source market (JO), insert-only.
 *
 * Preview (writes nothing), then apply:
 *   ../../scripts/node_modules/.bin/tsx src/scripts/sync-approved-ad-catalog.ts --actor=<admin user id>
 *   ../../scripts/node_modules/.bin/tsx src/scripts/sync-approved-ad-catalog.ts --actor=<admin user id> --apply
 * Add --convert to also run the existing JOD sync for every other open market (converted prices,
 * with each market's admin-set rate; a market without a rate changes nothing).
 *
 * With NODE_ENV=production it refuses unless DINAR_APPROVED_CATALOG_SYNC=confirm. The actor must be
 * an active admin; every write is in market_audit. The guards live in lib/ads/approved-catalog.ts.
 */
import { pool } from "@workspace/db";
import { syncApprovedAdCatalog } from "../lib/ads/approved-catalog";
import { syncJodPromotionCatalogAll } from "../lib/ads/jod-catalog-sync";
import { allMarkets, isMarketAvailable } from "../lib/markets";

const arg = (name: string) => process.argv.find((value) => value.startsWith(`--${name}=`))?.split("=")[1];
const flag = (name: string) => process.argv.includes(`--${name}`);
const actorId = arg("actor");
if (!actorId) {
  console.error("usage: sync-approved-ad-catalog.ts --actor=<admin user id> [--market=JO] [--apply] [--convert]");
  process.exit(2);
}
const apply = flag("apply");
try {
  const source = await syncApprovedAdCatalog({ marketCode: arg("market") ?? "JO", apply, actorId });
  const out: Record<string, unknown> = { mode: apply ? "APPLY" : "PREVIEW", source };
  if (flag("convert")) {
    const openMarketIds = (await allMarkets()).filter((market) => isMarketAvailable(market)).map((market) => market.id);
    out.converted = (await syncJodPromotionCatalogAll({ apply, actorId, openMarketIds })).map(({ marketId, currencyCode, status, counts, applied }) => ({ marketId, currencyCode, status, counts, applied }));
  }
  console.log(JSON.stringify(out, null, 2));
} finally {
  await pool.end();
}
