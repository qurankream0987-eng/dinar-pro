/**
 * Jassim Ads — the approved placement price cells as catalog rows (dev/test data entry).
 *
 * The conversation reads prices from `promotion_products` rows, never from code. This module only
 * writes the cells the owner listed on 2026-12-11, and only into a development or test database:
 *   - it refuses when NODE_ENV is production,
 *   - it refuses unless DINAR_DEV_SEED=1 or the disposable test-database guard is set,
 *   - it refuses a market whose currency is not JOD (the cells are JOD),
 *   - it only inserts missing rows; it never updates or deletes a row.
 *
 * Moved from src/scripts/seed-dev-ad-catalog.ts so tests can seed a fresh database themselves.
 * Cells other than HERO 7 days = 15 JOD are recorded from the FreeBuff handoff and still await the
 * owner's confirmation (see docs/process/jassimai-1.0-freebuff/12-jassim-ads-conversational-layer.md).
 */
import { and, eq } from "drizzle-orm";
import { db, markets, promotionProducts } from "@workspace/db";

export const APPROVED_AD_CELLS_JOD: readonly {
  placement: string;
  productType: string;
  subjectKinds: ("LISTING" | "STORE")[];
  days: number;
  jod: number;
  name: string;
  description: string;
}[] = [
  { placement: "HERO", productType: "HERO_BANNER", subjectKinds: ["LISTING", "STORE"], days: 3, jod: 8, name: "الشريط الرئيسي — 3 أيام", description: "ظهور أعلى الواجهة لمدة 3 أيام." },
  { placement: "HERO", productType: "HERO_BANNER", subjectKinds: ["LISTING", "STORE"], days: 7, jod: 15, name: "الشريط الرئيسي — 7 أيام", description: "ظهور أعلى الواجهة لمدة 7 أيام." },
  { placement: "HERO", productType: "HERO_BANNER", subjectKinds: ["LISTING", "STORE"], days: 14, jod: 27, name: "الشريط الرئيسي — 14 يومًا", description: "ظهور أعلى الواجهة لمدة 14 يومًا." },
  { placement: "TOP_BAR", productType: "TOP_BAR_AD", subjectKinds: ["LISTING"], days: 3, jod: 3, name: "الشريط فوق المحادثة — 3 أيام", description: "ظهور فوق المحادثة لمدة 3 أيام." },
  { placement: "TOP_BAR", productType: "TOP_BAR_AD", subjectKinds: ["LISTING"], days: 7, jod: 6, name: "الشريط فوق المحادثة — 7 أيام", description: "ظهور فوق المحادثة لمدة 7 أيام." },
  { placement: "TOP_BAR", productType: "TOP_BAR_AD", subjectKinds: ["LISTING"], days: 14, jod: 10, name: "الشريط فوق المحادثة — 14 يومًا", description: "ظهور فوق المحادثة لمدة 14 يومًا." },
  { placement: "TOP_BAR", productType: "TOP_BAR_AD", subjectKinds: ["LISTING"], days: 30, jod: 18, name: "الشريط فوق المحادثة — 30 يومًا", description: "ظهور فوق المحادثة لمدة 30 يومًا." },
];

export async function seedApprovedAdCatalog(input: { marketCode: string }, env: NodeJS.ProcessEnv = process.env) {
  if (env.NODE_ENV === "production") throw new Error("the approved ad catalog seed refuses to run with NODE_ENV=production");
  if (env.DINAR_DEV_SEED !== "1" && env.BDINAR_DISPOSABLE_TEST_DATABASE !== "1")
    throw new Error("set DINAR_DEV_SEED=1 to confirm this is a development or test database");
  const [market] = await db.select().from(markets).where(eq(markets.countryCode, input.marketCode));
  if (!market) throw new Error(`market ${input.marketCode} not found`);
  if (market.currencyCode !== "JOD") throw new Error(`market ${input.marketCode} is ${market.currencyCode}; the approved prices are JOD only`);
  const scale = 10 ** market.minorUnitScale;
  let inserted = 0;
  let skipped = 0;
  for (const row of APPROVED_AD_CELLS_JOD) {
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
  return { market: market.id, currency: market.currencyCode, inserted, skipped };
}
