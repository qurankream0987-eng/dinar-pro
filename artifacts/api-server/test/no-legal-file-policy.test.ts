/**
 * Owner decision (2026-12-13): Jassim no longer requires a per-country legal file or counsel
 * document. In a deployed environment every non-payment capability is open in every market; the
 * market's own operational switch (isActive/status) still decides whether a market is open, and
 * platform electronic payment keeps the full legal gate.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

const { pool } = await import("@workspace/db");
const { assertMarketLegalCapability, LEGAL_FILE_GATED_CAPABILITIES } = await import("../src/lib/d16-readiness");

const deployed = { NODE_ENV: "production", DINAR_DEPLOYMENT_ENV: "acceptance" };
const OPEN = ["INFORMATION_ONLY", "BROWSING", "LISTING_PUBLICATION", "TRANSACTIONS", "CASH_PAYMENT", "DELIVERY_OPERATIONS", "BUSINESS_ONBOARDING", "RESTRICTED_CATEGORIES"] as const;

await test("deployed: every non-payment capability is open in Arab markets without a legal file", async () => {
  for (const market of ["JO", "KW", "SA", "EG", "IQ", "SY"]) {
    for (const capability of OPEN) {
      const result = await assertMarketLegalCapability(market, capability as any, undefined, deployed);
      assert.equal(result.enabled, true, `${market} ${capability}`);
    }
  }
});

await test("deployed: platform electronic payment still requires the full legal activation", async () => {
  assert.deepEqual([...LEGAL_FILE_GATED_CAPABILITIES], ["ELECTRONIC_PAYMENT"]);
  await assert.rejects(
    assertMarketLegalCapability("KW", "ELECTRONIC_PAYMENT", undefined, deployed),
    (error: any) => error.code === "COUNTRY_INTAKE_NOT_ACTIVE",
  );
});

await pool.end();
