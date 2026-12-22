import { test } from "node:test";
import assert from "node:assert/strict";
import {
  notifyAdEvent,
  notifyAdminEvent,
  notifyAiSpendThreshold,
  notifyBillingEvent,
} from "../src/lib/notify-n5";
import { NOTIFY_CATALOG, renderNotification } from "../src/lib/notify-catalog";
import { resetNotifyStateForTests } from "../src/lib/notify";

const AD_ID = "11111111-2222-4333-8444-555555555555";

test("N-5 events stay silent when their flags are off", async () => {
  resetNotifyStateForTests();
  const baseEnv = { DINAR_PUSH: "true", OWNER_IDS: "owner-1" } as NodeJS.ProcessEnv;
  const noSend = { async send() { throw new Error("must not send"); } };

  const [ad] = await notifyAdEvent("ad.rejected", "u1", AD_ID, { env: baseEnv, transport: noSend });
  const [bill] = await notifyBillingEvent("billing.payment_failed", "u1", { env: baseEnv, transport: noSend });
  const [adm] = await notifyAdminEvent("ai.spend_80", { env: baseEnv, transport: noSend });

  assert.equal(ad!.outcome, "disabled");
  assert.equal(bill!.outcome, "disabled");
  assert.equal(adm!.outcome, "disabled");
});

test("billing notifications never mention Whop and keep amended copy", async () => {
  resetNotifyStateForTests();
  const payloads: Array<{ title: string; body: string; link: string }> = [];
  const env = { DINAR_PUSH: "true", DINAR_PUSH_BILLING: "true" } as NodeJS.ProcessEnv;

  const [res] = await notifyBillingEvent("billing.payment_failed", "u1", {
    env,
    isMuted: async () => false,
    isThrottled: async () => false,
    dedupeStore: new Map(),
    getTokens: async () => ["tok-valid-123456789012345"],
    transport: {
      async send(_t, msg) {
        payloads.push({ title: msg.title, body: msg.body, link: msg.link });
        return { sent: 1, invalidTokens: [] };
      },
    },
  });

  assert.equal(res!.outcome, "sent");
  assert.equal(payloads[0]!.title, "لم يتجدد اشتراكك");
  assert.equal(payloads[0]!.body, "حدّث طريقة الدفع");
  assert.equal(payloads[0]!.link, "/ai?openSurface=plan");
  assert.doesNotMatch(`${payloads[0]!.title} ${payloads[0]!.body}`, /whop/i);
});

test("bird.won sends urgent notification and promo.budget_low / bird.prize_delivery stay deferred", async () => {
  resetNotifyStateForTests();
  assert.equal("promo.budget_low" in NOTIFY_CATALOG, false);
  assert.equal("bird.prize_delivery" in NOTIFY_CATALOG, false);

  const bird = renderNotification("bird.won", { adId: AD_ID });
  assert.equal(bird.priority, "urgent");
  assert.equal(bird.title, "فزت بجائزة");
  assert.equal(bird.body, "افتح البطاقة لتأكيد عنوانك");
  assert.equal(bird.link, `/ai?openSurface=ads&adId=${AD_ID}`);

  assert.equal(NOTIFY_CATALOG["ad.daily_stats"].defaultOptIn, false);
  assert.equal(NOTIFY_CATALOG["ad.daily_stats"].priority, "digest");
});

test("admin AI spend alerts only go to OWNER_IDS and block non-owners", async () => {
  resetNotifyStateForTests();
  const env = { DINAR_PUSH: "true", DINAR_PUSH_ADMIN: "true", OWNER_IDS: "owner-1" } as NodeJS.ProcessEnv;
  const sentTo: string[] = [];

  const below = await notifyAiSpendThreshold(50, { env });
  assert.deepEqual(below, []);

  const [ok80] = await notifyAiSpendThreshold(80, {
    env,
    isMuted: async () => false,
    isThrottled: async () => false,
    dedupeStore: new Map(),
    getTokens: async () => ["tok-valid-123456789012345"],
    recordLog: (e) => { sentTo.push(e.recipientId); },
    transport: { async send() { return { sent: 1, invalidTokens: [] }; } },
  });
  assert.equal(ok80!.outcome, "sent");
  assert.deepEqual(sentTo, ["owner-1"]);

  const [blocked] = await notifyAdminEvent(
    "ai.spend_100",
    { env, isMuted: async () => false, isThrottled: async () => false, dedupeStore: new Map() },
    ["regular-user"],
  );
  assert.equal(blocked!.outcome, "forbidden");
});
