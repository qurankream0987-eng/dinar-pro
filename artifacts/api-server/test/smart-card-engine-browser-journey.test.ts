/**
 * Smart card engine 1A-4 — real browser journey (390 and 1440) over the user's own server cards.
 * The cards are composed by the server engine and stored as the server stores every card; the browser
 * only sends events. Fixture stores and prices are fictional test data. No network, no money.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, unlink } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { db, markets, pool, smartStoreCards } from "@workspace/db";
import { SMART_STORE_FIXTURES } from "@workspace/api-zod/smart-store-card-fixtures";
import type { SmartStoreCard } from "@workspace/api-zod/smart-store-card";
import app from "../src/app";
import { composeCard } from "../src/lib/card-engine";
import { searchMarketplaceListings } from "../src/lib/marketplace-listings";
import { resolveMarket } from "../src/lib/markets";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;

async function register() {
  const response = await fetch(base + "/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ displayName: "اختبار محرك البطاقات", phoneCountryCode: "+962", phoneNumber: `79${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`, accountCountry: "JO", password: "card-engine-local-1", confirmPassword: "card-engine-local-1", acceptTerms: true }),
  });
  const data: any = await response.json();
  assert.equal(response.status, 201, JSON.stringify(data));
  return { id: data.user.id as string, cookie: response.headers.getSetCookie().find((value) => value.startsWith("bdinar_session="))!.split(";")[0]! };
}

async function store(ownerUserId: string, fixture: SmartStoreCard, subject?: "STORE") {
  const card = composeCard({ ...structuredClone(fixture), cardId: randomUUID(), revision: 1 }, subject ? { subject } : {});
  await db.insert(smartStoreCards).values({ id: card.cardId, ownerUserId, marketId: "JO", conversationId: null, messageId: null, revision: 1, card });
  return card.cardId;
}

await test("smart card engine: stage, events, stale revisions and sizes in a real browser at 390 and 1440", async () => {
  const actor = await register();
  const outfit = structuredClone(SMART_STORE_FIXTURES.FASHION);
  outfit.sections.push(
    { kind: "VARIANT_PICKER", groupId: "jacket", label: "الجاكيت", style: "SWATCH", options: [{ id: "j-navy", label: "كحلي", color: "#1e3a8a", available: true, selected: true }, { id: "j-grey", label: "رمادي", color: "#6b7280", available: false, selected: false }] },
    { kind: "VARIANT_PICKER", groupId: "shoes", label: "الحذاء", style: "CHIP", options: [{ id: "s-brown", label: "بني", available: true, selected: true }, { id: "s-black", label: "أسود", available: true, selected: false }] },
  );
  const [row] = await db.select().from(markets).where(eq(markets.id, "JO"));
  const market = await resolveMarket(row!);
  const listings = (await searchMarketplaceListings(market, { search: "", limit: 40 })) as any[];
  const listing = listings.find((item) => item.unitPrice !== null);
  assert.ok(listing, "the seed has a priced listing");
  const issued = await fetch(base + "/smart-store/cards", { method: "POST", headers: { "content-type": "application/json", cookie: actor.cookie }, body: JSON.stringify({ listingIds: [listing.id] }) });
  assert.equal(issued.status, 201);
  const ids = {
    food: await store(actor.id, SMART_STORE_FIXTURES.FOOD),
    furniture: await store(actor.id, SMART_STORE_FIXTURES.FURNITURE),
    outfit: await store(actor.id, outfit),
    services: await store(actor.id, SMART_STORE_FIXTURES.SERVICES),
    set: await store(actor.id, SMART_STORE_FIXTURES.ACCESSORIES),
    listing: ((await issued.json()) as SmartStoreCard).cardId,
  };
  const web = await startDinarBrowserTestWeb(base.replace(/\/api$/, ""));
  const resultPath = `/tmp/dinar-card-engine-browser-${randomUUID()}.json`;
  try {
    await promisify(execFile)(process.execPath, [process.cwd() + "/../dinar/test/smart-card-engine-ui.mjs"], {
      cwd: process.cwd() + "/../dinar",
      env: { ...process.env, ENGINE_WEB_BASE: web.baseUrl, ENGINE_COOKIE: actor.cookie, ENGINE_CARDS: JSON.stringify(ids), ENGINE_RESULT: resultPath },
      timeout: 240_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    const report = JSON.parse(await readFile(resultPath, "utf8"));
    console.log("CARD_ENGINE_BROWSER", JSON.stringify(report));
    assert.equal(report.failure, undefined, report.failure);
    assert.deepEqual(report.widths, [390, 1440]);
    assert.equal(report.checks.length, 8);
    assert.equal(report.eventPosts, 6, "every tap went to the server (pickles, cheese, a stale tap, a colour, a garment, one for three instant clicks)");
    // The server's copy holds what the browser showed (no client state survives a reload).
    const [food] = await db.select().from(smartStoreCards).where(eq(smartStoreCards.id, ids.food));
    const stage = (food!.card as SmartStoreCard).sections.find((section) => section.kind === "STAGE") as any;
    assert.deepEqual(stage.layers.map((layer: any) => [layer.optionId, layer.active]), [["cheese", false], ["pickles", true], ["sauce", false]]);
    assert.equal((await pool.query("select count(*)::int n from orders where buyer_id=$1", [actor.id])).rows[0].n, 0, "no order from a card interaction");
  } finally {
    await web.stop();
    await unlink(resultPath).catch(() => undefined);
  }
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});
