import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { commercialPolicies, db } from "@workspace/db";
import { DEFAULT_COMMERCIAL_POLICY, getCommercialPolicy } from "../src/lib/commercial-policy";

const marketId = "JO";

test("PN-01 a stored version with the old «دينار» plan names reads as «جاسم», with the same id, price and status", async () => {
  const stored = structuredClone(DEFAULT_COMMERCIAL_POLICY) as any;
  delete stored.version;
  stored.subscriptionPlans.plans.DINAR_GO.nameAr = "دينار جو";
  stored.subscriptionPlans.plans.DINAR_PRO.nameAr = "دينار برو";
  const id = randomUUID();
  await db.insert(commercialPolicies).values({ id, marketId, version: 990_001, effectiveFrom: new Date(Date.now() - 1_000), policy: stored });
  try {
    const read = await getCommercialPolicy(marketId);
    assert.equal(read.version, 990_001, "the stored version is the one read");
    assert.equal(read.subscriptionPlans.plans.DINAR_GO!.nameAr, "جاسم جو");
    assert.equal(read.subscriptionPlans.plans.DINAR_PRO!.nameAr, "جاسم برو");
    for (const code of ["DINAR_GO", "DINAR_PRO"] as const)
      assert.deepEqual(
        { ...read.subscriptionPlans.plans[code], nameAr: "" },
        { ...stored.subscriptionPlans.plans[code], nameAr: "" },
        `${code}: only the name changes`,
      );
  } finally {
    await db.delete(commercialPolicies).where(eq(commercialPolicies.id, id));
  }
});
