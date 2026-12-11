/**
 * Dev/test seed for the Jassim Ads placement catalog.
 *
 * It writes the owner-approved prices as catalog rows, not as code: this file is the operator's
 * data entry, and the conversation reads the rows. It never runs against production data:
 *   - it refuses when NODE_ENV is production,
 *   - it refuses without DINAR_DEV_SEED=1,
 *   - it refuses a market whose currency is not JOD (the approved prices are JOD),
 *   - it only inserts rows that do not exist; it never updates or deletes a row.
 *
 * Usage: DINAR_DEV_SEED=1 node --experimental-strip-types src/scripts/seed-dev-ad-catalog.ts --market JO
 */
import { and, eq } from "drizzle-orm";
import { db, markets, promotionProducts } from "@workspace/db";

/** Owner-approved prices, in whole JOD, per placement and duration (2026-12-11). */
const APPROVED_JOD: { placement: string; productType: string; subjectKinds: ("LISTING" | "STORE")[]; days: number; jod: number; name: string; description: string }[] = [
  { placement: "HERO", productType: "HERO_BANNER", subjectKinds: ["LISTING", "STORE"], days: 3, jod: 8, name: "الشريط الرئيسي — 3 أيام", description: "ظهور أعلى الواجهة لمدة 3 أيام." },
  { placement: "HERO", productType: "HERO_BANNER", subjectKinds: ["LISTING", "STORE"], days: 7, jod: 15, name: "الشريط الرئيسي — 7 أيام", description: "ظهور أعلى الواجهة لمدة 7 أيام." },
  { placement: "HERO", productType: "HERO_BANNER", subjectKinds: ["LISTING", "STORE"], days: 14, jod: 27, name: "الشريط الرئيسي — 14 يومًا", description: "ظهور أعلى الواجهة لمدة 14 يومًا." },
  { placement: "TOP_BAR", productType: "TOP_BAR_AD", subjectKinds: ["LISTING"], days: 3, jod: 3, name: "الشريط فوق المحادثة — 3 أيام", description: "ظهور فوق المحادثة لمدة 3 أيام." },
  { placement: "TOP_BAR", productType: "TOP_BAR_AD", subjectKinds: ["LISTING"], days: 7, jod: 6, name: "الشريط فوق المحادثة — 7 أيام", description: "ظهور فوق المحادثة لمدة 7 أيام." },
  { placement: "TOP_BAR", productType: "TOP_BAR_AD", subjectKinds: ["LISTING"], days: 14, jod: 10, name: "الشريط فوق المحادثة — 14 يومًا", description: "ظهور فوق المحادثة لمدة 14 يومًا." },
  { placement: "TOP_BAR", productType: "TOP_BAR_AD", subjectKinds: ["LISTING"], days: 30, jod: 18, name: "الشريط فوق المحادثة — 30 يومًا", description: "ظهور فوق المحادثة لمدة 30 يومًا." },
];

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("seed-dev-ad-catalog refuses to run with NODE_ENV=production");
  if (process.env.DINAR_DEV_SEED !== "1") throw new Error("set DINAR_DEV_SEED=1 to confirm this is a development or test database");
  const code = process.argv.find((arg) => arg.startsWith("--market="))?.split("=")[1] ?? "JO";
  const [market] = await db.select().from(markets).where(eq(markets.countryCode, code));
  if (!market) throw new Error(`market ${code} not found`);
  if (market.currencyCode !== "JOD") throw new Error(`market ${code} is ${market.currencyCode}; the approved prices are JOD only`);
  const scale = 10 ** market.minorUnitScale;
  let inserted = 0;
  let skipped = 0;
  for (const row of APPROVED_JOD) {
    const [existing] = await db
      .select({ id: promotionProducts.id })
      .from(promotionProducts)
      .where(and(eq(promotionProducts.marketId, market.id), eq(promotionProducts.placement, row.placement), eq(promotionProducts.durationDays, row.days), eq(promotionProducts.pricingUnit, "PERIOD")));
    if (existing) {
      skipped += 1;
      continue;
    }
    await db.insert(promotionProducts).values({
      id: `dev-${row.placement.toLowerCase()}-${row.days}d-${market.id}`,
      marketId: market.id,
      categoryId: null,
      name: row.name,
      placement: row.placement,
      productType: row.productType,
      chargingMode: "FIXED",
      pricingVersion: 1,
      priceMinor: row.jod * scale,
      currencyCode: market.currencyCode,
      durationDays: row.days,
      pricingUnit: "PERIOD",
      subjectKinds: row.subjectKinds,
      description: row.description,
      enabled: true,
    });
    inserted += 1;
  }
  console.log(JSON.stringify({ market: market.id, currency: market.currencyCode, inserted, skipped }, null, 2));
}

await main();
