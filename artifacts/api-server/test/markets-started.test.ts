/** Which markets Jassim has started in: read from each market's own approved assistant budget, for the public list and the visitor's first message. */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { commercialPolicies, db, markets, pool } from "@workspace/db";
import { DEFAULT_AI_USAGE_POLICY } from "../src/lib/ai-usage-policy";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
after(async () => { server.close(); await pool.end(); });
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(inArray(markets.id, ["JO", "SA"]));

const started = async () => Object.fromEntries(((await (await fetch(`${base}/markets`)).json()) as { id: string; started?: boolean }[]).map((row) => [row.id, row.started]));
const guestSays = async (message: string, market: string) =>
  (await fetch(`${base}/ai/preview`, { method: "POST", headers: { "content-type": "application/json", cookie: `bdinar_guest_market=${market}` }, body: JSON.stringify({ message, marketId: market }) })).text();

test("MS-01 with no approved budget anywhere, no market is told apart", async () => {
  assert.deepEqual([(await started()).JO, (await started()).SA], [undefined, undefined]);
});

test("MS-02 once Jordan has its budget, the others are «coming soon» and a visitor there picks a started market", async () => {
  await db.insert(commercialPolicies).values({ id: randomUUID(), marketId: "JO", version: 70_001, effectiveFrom: new Date(Date.now() - 1_000), policy: { aiUsage: { ...DEFAULT_AI_USAGE_POLICY, spend: { ...DEFAULT_AI_USAGE_POLICY.spend, global: { ...DEFAULT_AI_USAGE_POLICY.spend.global, limitMicros: 1_000_000 } } } } });
  try {
    assert.deepEqual([(await started()).JO, (await started()).SA], [undefined, false]);
    assert.match(await guestSays("بدي سيارة", "SA"), /سوق .*السعودية غير متاح حاليًا/u);
    assert.doesNotMatch(await guestSays("بدي سيارة", "JO"), /غير متاح حاليًا/u);
  } finally {
    await db.delete(commercialPolicies).where(eq(commercialPolicies.version, 70_001));
  }
});
