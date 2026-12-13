/**
 * Jassim Ads — D1: the application schema and the approved migration must agree.
 *
 * Pure and offline: it reads the files as text and compares the value lists of the CHECK
 * constraints the migration replaces. It runs no database and changes nothing. It proves that the
 * Drizzle schema and the SQL the database already has accept exactly the same placements and
 * product types; it does not prove that the migration was applied to any database.
 *
 * The migration is 0090 on the integration line (it was 0089 on the build line; the same file, one
 * number later, because 0089 is the push-token migration there).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const SCHEMA = readFileSync(new URL("../../../lib/db/src/schema/index.ts", import.meta.url), "utf8");
const MIGRATION = readFileSync(new URL("../../../lib/db/drizzle/0094_ad_catalog_completion.sql", import.meta.url), "utf8");
const JOURNAL = readFileSync(new URL("../../../lib/db/drizzle/meta/_journal.json", import.meta.url), "utf8");
const MANIFEST = readFileSync(new URL("../../../lib/db/drizzle/release-manifest.json", import.meta.url), "utf8");
const GUARD = readFileSync(new URL("../../../lib/db/src/clone-migration-guard.ts", import.meta.url), "utf8");

/** The constraints the migration replaces, in the order it touches them. */
const CONSTRAINTS = [
  "promotion_products_placement_valid",
  "promotion_products_type_valid",
  "promotion_products_type_placement",
  "promotion_products_category_scope",
  "promotion_products_subject_kinds_valid",
  "listing_promotions_placement_valid",
  "store_promotions_placement_valid",
] as const;

const tokensOf = (block: string): string[] =>
  [...new Set([...block.matchAll(/'([A-Z_]+)'/g)].map((match) => match[1]!))].sort();

const migrationBlock = (name: string): string => {
  const match = new RegExp(`"${name}" CHECK \\(([\\s\\S]*?)\\);`, "u").exec(MIGRATION);
  assert.ok(match, `migration 0094 holds ${name}`);
  return match[1]!;
};

const schemaBlock = (name: string): string => {
  const match = new RegExp(`"${name}",\\s*sql\`([\\s\\S]*?)\``, "u").exec(SCHEMA);
  assert.ok(match, `the drizzle schema holds ${name}`);
  return match[1]!;
};

for (const name of CONSTRAINTS) {
  test(`SCHEMA-0094: ${name} accepts the same values in the schema and in migration 0094`, () => {
    assert.deepEqual(tokensOf(schemaBlock(name)), tokensOf(migrationBlock(name)));
  });
}

test("SCHEMA-0094: TOP_BAR is a listing placement in both sources, and stores keep their own list", () => {
  assert.ok(tokensOf(schemaBlock("listing_promotions_placement_valid")).includes("TOP_BAR"));
  assert.ok(tokensOf(migrationBlock("listing_promotions_placement_valid")).includes("TOP_BAR"));
  // D2 keeps the owner rule in the application, but the schema must still mirror 0089 exactly.
  assert.ok(tokensOf(schemaBlock("store_promotions_placement_valid")).includes("TOP_BAR"));
  assert.deepEqual(tokensOf(schemaBlock("store_promotions_placement_valid")), [
    "FEATURED_STORE",
    "HERO",
    "SIDEBAR",
    "STORE_BOOST",
    "TOP_BAR",
  ]);
});

/**
 * The registration rule: a migration file that no journal, manifest or clone guard knows is a file
 * the database will never run. 0090 must be registered in all three.
 */
test("SCHEMA-0094: the migration is registered in the journal, the release manifest and the clone guard", () => {
  assert.match(JOURNAL, /0094_ad_catalog_completion/);
  assert.match(MANIFEST, /0094_ad_catalog_completion/);
  assert.match(GUARD, /0094_ad_catalog_completion/);
});

test("SCHEMA-0094: no unregistered TOP_BAR migration file is left beside it", () => {
  assert.doesNotMatch(JOURNAL, /0089_top_bar_placement/);
});
