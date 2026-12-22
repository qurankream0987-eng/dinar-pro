import { test } from "node:test";
import assert from "node:assert/strict";
import { notifyConnectEvent, notifyOrderStatus } from "../src/lib/order-notify";
import { resetNotifyStateForTests } from "../src/lib/notify";

const ORDER_ID = "11111111-2222-4333-8444-555555555555";
const INT_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

const ON_ENV = {
  DINAR_PUSH: "true",
  DINAR_CONNECT_ENABLED: "true",
  DINAR_PUSH_ORDERS: "true",
} as NodeJS.ProcessEnv;

test("notifyOrderStatus stays silent when flags are off or status unchanged", async () => {
  resetNotifyStateForTests();
  const off = await notifyOrderStatus({ id: ORDER_ID, businessOwnerId: "biz-1", customerId: "cust-1" }, null, "created", {
    env: {},
    transport: { async send() { throw new Error("must not send"); } },
  });
  assert.equal(off[0]!.outcome, "disabled");

  const same = await notifyOrderStatus({ id: ORDER_ID, customerId: "cust-1" }, "accepted", "accepted", {
    env: ON_ENV,
    transport: { async send() { throw new Error("must not send"); } },
  });
  assert.deepEqual(same, []);
});

test("manual business without account never receives Push", async () => {
  resetNotifyStateForTests();
  const sent: string[] = [];
  const res = await notifyOrderStatus(
    { id: ORDER_ID, customerId: "cust-1", businessOwnerId: "biz-1", isManualNoAccount: true },
    null,
    "created",
    {
      env: ON_ENV,
      isMuted: async () => false,
      isThrottled: async () => false,
      dedupeStore: new Map(),
      getTokens: async () => ["tok-valid-123456789012345"],
      transport: { async send(_t, m) { sent.push(m.body); return { sent: 1, invalidTokens: [] }; } },
    },
  );
  assert.deepEqual(res, []);
  assert.equal(sent.length, 0);
});

test("delivery.picked_up sends role-specific copy to buyer and seller", async () => {
  resetNotifyStateForTests();
  const titles: string[] = [];
  const res = await notifyOrderStatus(
    { id: ORDER_ID, customerId: "buyer-1", sellerId: "seller-1" },
    "assigned",
    "picked_up",
    {
      env: ON_ENV,
      isMuted: async () => false,
      isThrottled: async () => false,
      dedupeStore: new Map(),
      getTokens: async () => ["tok-valid-123456789012345"],
      transport: { async send(_t, m) { titles.push(m.title); return { sent: 1, invalidTokens: [] }; } },
    },
  );
  assert.equal(res.length, 2);
  assert.deepEqual(titles, ["السائق في الطريق إليك", "استُلم الغرض منك"]);
});

test("order.cancelled excludes actor who cancelled", async () => {
  resetNotifyStateForTests();
  const recipients: string[] = [];
  const res = await notifyOrderStatus(
    { id: ORDER_ID, customerId: "buyer-1", sellerId: "seller-1", businessOwnerId: "biz-1", actorId: "buyer-1" },
    "accepted",
    "cancelled",
    {
      env: ON_ENV,
      isMuted: async () => false,
      isThrottled: async () => false,
      dedupeStore: new Map(),
      getTokens: async () => ["tok-valid-123456789012345"],
      recordLog: (e) => { recipients.push(e.recipientId); },
      transport: { async send() { return { sent: 1, invalidTokens: [] }; } },
    },
  );
  assert.equal(res.length, 2);
  assert.deepEqual(recipients.sort(), ["biz-1", "seller-1"]);
});

test("notifyConnectEvent handles trial_ended and manual_link_expiring with safe links", async () => {
  resetNotifyStateForTests();
  const links: string[] = [];
  const common = {
    env: { DINAR_PUSH: "true", DINAR_CONNECT_ENABLED: "true" } as NodeJS.ProcessEnv,
    isMuted: async () => false,
    isThrottled: async () => false,
    dedupeStore: new Map(),
    getTokens: async () => ["tok-valid-123456789012345"],
    transport: { async send(_t: string[], m: { link: string }) { links.push(m.link); return { sent: 1, invalidTokens: [] }; } },
  };
  const [trial] = await notifyConnectEvent("connect.trial_ended", "biz-1", { integrationId: INT_ID }, common);
  const [expiring] = await notifyConnectEvent("connect.manual_link_expiring", "biz-1", { orderId: ORDER_ID }, common);
  assert.equal(trial!.outcome, "sent");
  assert.equal(expiring!.outcome, "sent");
  assert.deepEqual(links, [
    `/ai?openSurface=connect&integrationId=${INT_ID}`,
    `/ai?openSurface=orders&orderId=${ORDER_ID}`,
  ]);
});
