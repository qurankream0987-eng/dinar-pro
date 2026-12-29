/**
 * Jassim Bird («جاسم الطائر») — browser journey (real Chromium, the Vite web app, the real API, a
 * disposable DB). The campaign fee moves in the SANDBOX ad wallet only; no provider, no money.
 *   - a visitor gets no bird and makes no bird request
 *   - mobile: the bird is labelled sponsored, names the advertiser, leaks no answer, never covers the
 *     composer; a wrong answer shows the fixed message, the bird leaves, the cooldown holds on reload
 *   - the manual exception lists the campaigns and plays one without bringing back the automatic bird
 *   - dismiss; reduced motion stops every animation
 *   - desktop: a win opens the Reward Pass with a QR and a short code; the pass saves as a picture; the
 *     winner shares a phone with the advertiser by consent and withdraws it
 *   - the merchant verifies the code, redeems once, a repeat is refused; a new campaign card in chat
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, unlink } from "node:fs/promises";
import { and, eq, ne } from "drizzle-orm";
import { birdCampaigns, birdRewards, db, markets, offers, pool } from "@workspace/db";
import "./local-object-storage";
import app from "../src/app";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { createTopupIntent, simulateTopupCapture } from "../src/lib/commercial-ledger";
import { marketFor } from "../src/lib/markets";
import { BIRD_ALREADY_REDEEMED, BIRD_WRONG_MESSAGE, approveBirdCampaign, createBirdDraft, updateBirdCampaign } from "../src/lib/ads/jassim-bird";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.BDINAR_PROMOTIONS_ENABLED = "true";
process.env.DINAR_JASSIM_ADS = "true";
delete process.env.DINAR_ADS_WALLET_PROVIDER;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  await pool.end();
});
let ipn = Math.floor(Math.random() * 30_000);
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(`${origin}/api${path}`, {
    method,
    headers: { "content-type": "application/json", "X-Forwarded-For": `198.19.${(ipn >> 8) & 255}.${ipn++ & 255}`, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await r.text();
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 55_570_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Jb-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `Bird ${label}`,
    accountCountry: "KW",
    phoneCountryCode: "+965",
    phoneNumber,
    password,
    confirmPassword: password,
    acceptTerms: true,
    verificationToken: v.data.verificationToken,
  });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie };
}
async function publish(seller: Actor, title: string) {
  const photo = await uploadListingPhoto(`${origin}/api`, seller.cookie);
  const created = await request(
    "/listings",
    "POST",
    {
      title,
      description: `${title} بحالة ممتازة مع العلبة`,
      category: "إلكترونيات",
      categoryId: "electronics",
      area: "خلدا",
      city: "عمان",
      attributes: { condition: "جديد" },
      unitPrice: "25",
      inventoryMode: "LIMITED",
      availableQuantity: 5,
      fulfilmentType: "PICKUP",
      imageUrl: photo,
      imageUrls: [],
      contactSharing: { phone: true, whatsapp: false },
      paymentMethods: ["CASH_DIRECT"],
    },
    seller.cookie,
  );
  assert.equal(created.status, 201, created.raw);
  await db.update(offers).set({ data: { ...(created.data as Record<string, unknown>), imageUrl: photo, imageUrls: [photo] } }).where(eq(offers.id, created.data.id));
  return created.data.id as string;
}

await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const market = await marketFor({ actor: { activeMarketId: "JO" } });
const run = randomUUID().slice(0, 4);
const seller = await account("seller");
const wrong = await account("wrong");
const dismiss = await account("dismiss");
const reduced = await account("reduced");
const winner = await account("winner");
const lookup = await account("lookup");

async function browser(fixture: unknown, web: { baseUrl: string }) {
  const reportPath = `/tmp/dinar-bird-${randomUUID()}.json`;
  let runError: unknown;
  try {
    await promisify(execFile)(process.execPath, [`${process.cwd()}/../dinar/test/jassim-bird-ui.mjs`], {
      cwd: `${process.cwd()}/../dinar`,
      env: { ...process.env, JB_WEB: web.baseUrl, JB_API: origin, JB_REPORT: reportPath, JB_SHOTS: `${process.env.DINAR_BROWSER_EVIDENCE_DIR ?? `${process.cwd()}/.test-build/browser-evidence`}/jassim-bird`, JB_FIXTURE: JSON.stringify(fixture) },
      timeout: 600_000,
      maxBuffer: 20 * 1024 * 1024,
    });
  } catch (error) {
    runError = error;
  }
  let report: any;
  try {
    report = JSON.parse(await readFile(reportPath, "utf8"));
    await unlink(reportPath);
  } catch {}
  console.log("JASSIM_BIRD_BROWSER", JSON.stringify(report));
  if (!report) throw runError ?? new Error("no browser report");
  assert.equal(report.failure, undefined, report.failure);
  assert.deepEqual(report.pageErrors, []);
  assert.deepEqual(report.consoleErrors, []);
  assert.deepEqual(report.externalRequests, []);
  return report;
}

test("JB-UI browser: visitor none; strip labelled, no leak, never over the composer; wrong answer, cooldown, manual list, dismiss, reduced motion, Reward Pass, merchant verify and redeem, draft card — mobile and desktop, RTL", async () => {
  const productTitle = `ساعة الطائر ${run}`;
  const prompt = "ما لون الساعة في الصورة؟";
  const answer = `زمردي${run}`;
  const listingId = await publish(seller, productTitle);
  const secondTitle = `نظارة الطائر ${run}`;
  await publish(seller, secondTitle);
  const draft = await createBirdDraft({ actorId: seller.id, market, listingId });
  await updateBirdCampaign({
    actorId: seller.id,
    id: draft.id,
    patch: { rules: { stages: [{ prompt, answers: [answer] }] }, rewardKind: "PHYSICAL", rewardLabel: "ساعة هدية من المتجر", inventoryTotal: 5, durationMinutes: 3 * 24 * 60 },
  });
  const intent = await createTopupIntent({ userId: seller.id, market, amountMinor: 20_000, idempotencyKey: `jbui-${randomUUID()}` });
  assert.equal((await simulateTopupCapture({ userId: seller.id, market, topupId: intent.id })).credited, true);
  const approved = await approveBirdCampaign({ actorId: seller.id, market, id: draft.id });
  assert.equal(approved.status, "ACTIVE", JSON.stringify(approved));
  // Only this campaign serves, so the journey is deterministic.
  await db.update(birdCampaigns).set({ status: "PAUSED" }).where(and(ne(birdCampaigns.id, draft.id), eq(birdCampaigns.status, "ACTIVE")));
  const listed = await request("/jassim-bird/campaigns", "GET", undefined, lookup.cookie);
  assert.equal(listed.status, 200, listed.raw);
  const advertiser = (listed.data.campaigns as { id: string; advertiser: string }[]).find((item) => item.id === draft.id)?.advertiser;
  assert.ok(advertiser);

  const web = await startDinarBrowserTestWeb(origin);
  try {
    const report = await browser(
      { seller, wrong, dismiss, reduced, winner, productTitle, secondTitle, prompt, answer, wrongAnswer: "أحمر", advertiser, wrongMessage: BIRD_WRONG_MESSAGE, alreadyRedeemed: BIRD_ALREADY_REDEEMED },
      web,
    );
    assert.ok(report.checks.length >= 55, JSON.stringify(report.checks.map((c: { name: string }) => c.name)));
    const rewards = await db.select().from(birdRewards).where(eq(birdRewards.birdCampaignId, draft.id));
    assert.equal(rewards.length, 1, "one win, one reward");
    assert.equal(rewards[0]!.userId, winner.id);
    assert.equal(rewards[0]!.status, "REDEEMED", "the browser redemption is what the database holds");
    const drafts = await db.select().from(birdCampaigns).where(and(eq(birdCampaigns.sellerId, seller.id), eq(birdCampaigns.status, "DRAFT")));
    assert.equal(drafts.length, 1, "the chat created one draft");

    // The many ways to call the bird, behind their switch.
    // With direct orders too, so the sidebar carries every shortcut it can.
    process.env.DINAR_BIRD_ON_REQUEST = "true";
    process.env.DINAR_DIRECT_ORDERS = "true";
    try {
      await browser({ ways: true, seller, player: { phone: await account("ways-phone"), desktop: await account("ways-desktop") } }, web);

      // A price for the winner alone: set on the card by the seller, used from the prize by a winner.
      process.env.DINAR_BIRD_WINNER_PRICE = "true";
      const lamp = await publish(seller, `مصباح ${run}`);
      const offer = await createBirdDraft({ actorId: seller.id, market, listingId: lamp });
      await updateBirdCampaign({ actorId: seller.id, id: offer.id, patch: { rules: { stages: [{ prompt: "ما لون المصباح؟", answers: ["أبيض"] }] }, winnerPriceMinor: 1000, inventoryTotal: 2 } });
      const more = await createTopupIntent({ userId: seller.id, market, amountMinor: 20_000, idempotencyKey: `jbwp-${randomUUID()}` });
      await simulateTopupCapture({ userId: seller.id, market, topupId: more.id });
      const live = await approveBirdCampaign({ actorId: seller.id, market, id: offer.id });
      assert.equal(live.status, "ACTIVE", JSON.stringify(live));
      await db.update(birdCampaigns).set({ status: "PAUSED" }).where(and(ne(birdCampaigns.id, offer.id), eq(birdCampaigns.status, "ACTIVE")));
      const buyer = await account("buyer");
      const shown = await request("/jassim-bird/current", "GET", undefined, buyer.cookie);
      await request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/open`, "POST", {}, buyer.cookie);
      const won = await request(`/jassim-bird/exposures/${shown.data.bird.exposureId}/answer`, "POST", { answer: "أبيض", idempotencyKey: `k-${randomUUID()}` }, buyer.cookie);
      assert.equal(won.data.outcome, "WON", won.raw);
      const draftTitle = `كرسي ${run}`;
      await publish(seller, draftTitle);
      await browser({ winnerPrice: true, seller, buyer, draftTitle }, web);
    } finally {
      delete process.env.DINAR_BIRD_WINNER_PRICE;
      delete process.env.DINAR_BIRD_ON_REQUEST;
      delete process.env.DINAR_DIRECT_ORDERS;
    }
  } finally {
    await web.stop();
  }
});
