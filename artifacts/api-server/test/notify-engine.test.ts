import { test } from "node:test";
import assert from "node:assert/strict";
import { safeDeepLink } from "@workspace/global";
import {
  DEFAULT_QUIET_HOURS,
  getRecentNotifyLogsForTests,
  isInQuietHours,
  notify,
  resetNotifyStateForTests,
  type NotifyLogEntry,
} from "../src/lib/notify";
import {
  LEGACY_DEAL_EVENT_MAP,
  NOTIFY_CATALOG,
  NOTIFY_EVENT_KEYS,
  renderNotification,
  sanitizeLabel,
} from "../src/lib/notify-catalog";

const ID_1 = "11111111-2222-4333-8444-555555555555";
const ID_2 = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

test("every catalog event renders Arabic lock-screen-safe copy and allowlisted link", () => {
  assert.ok(NOTIFY_EVENT_KEYS.length >= 40, "Expected full event catalog");
  assert.equal("promo.budget_low" in NOTIFY_CATALOG, false, "promo.budget_low must be deferred");

  for (const key of NOTIFY_EVENT_KEYS) {
    const r = renderNotification(key, {
      inquiryId: ID_1,
      orderId: ID_1,
      adId: ID_1,
      integrationId: ID_1,
      listingTitle: "غسالة LG سرية",
      planName: "Go",
    });
    assert.ok(r.title.length > 0 && r.title.length <= 40, `Title bounds violated for ${key}: ${r.title}`);
    assert.ok(r.body.length > 0 && r.body.length <= 90, `Body bounds violated for ${key}: ${r.body}`);
    assert.equal(safeDeepLink(r.link), r.link, `Unsafe link for ${key}: ${r.link}`);
    assert.doesNotMatch(`${r.title} ${r.body}`, /whop/i, `Must never mention Whop in ${key}`);
    assert.doesNotMatch(`${r.title} ${r.body}`, /غسالة|LG|سرية/, `Must never include listing name in ${key}`);
  }
});

test("2026-12-22 amendments: exact copy, categories, priorities, and links", () => {
  const billingFail = renderNotification("billing.payment_failed");
  assert.equal(billingFail.title, "لم يتجدد اشتراكك");
  assert.equal(billingFail.body, "حدّث طريقة الدفع");
  assert.equal(billingFail.priority, "urgent");
  assert.equal(billingFail.link, "/ai?openSurface=plan");

  const trialEnded = renderNotification("connect.trial_ended", { integrationId: ID_1 });
  assert.equal(trialEnded.category, "orders");
  assert.equal(trialEnded.title, "انتهت تجربة Connect");
  assert.equal(trialEnded.body, "اشترك في Go أو Pro ليعود الربط");
  assert.equal(trialEnded.link, `/ai?openSurface=connect&integrationId=${ID_1}`);

  const manualExpiring = renderNotification("connect.manual_link_expiring", { orderId: ID_2 });
  assert.equal(manualExpiring.category, "orders");
  assert.equal(manualExpiring.title, "رابط طلب لم يُفتح بعد");
  assert.equal(manualExpiring.body, "ينتهي خلال ساعتين، أرسله لنشاطك");
  assert.equal(manualExpiring.link, `/ai?openSurface=orders&orderId=${ID_2}`);

  const birdWon = renderNotification("bird.won", { adId: ID_1 });
  assert.equal(birdWon.category, "ads");
  assert.equal(birdWon.priority, "urgent");
  assert.equal(birdWon.title, "فزت بجائزة");
  assert.equal(birdWon.body, "افتح البطاقة لتأكيد عنوانك");
  assert.equal(birdWon.link, `/ai?openSurface=ads&adId=${ID_1}`);
});

test("sanitizeLabel strips phone numbers, emails, URLs, and prices and caps at 30 chars", () => {
  const dirty = "غسالة 0791234567 سعر 180 دينار user@example.com https://evil.test/x";
  const clean = sanitizeLabel(dirty);
  assert.doesNotMatch(clean, /0791234567/);
  assert.doesNotMatch(clean, /180/);
  assert.doesNotMatch(clean, /@/);
  assert.doesNotMatch(clean, /https?:/);
  assert.ok(clean.length <= 30);

  const long = "منتج تجريبي بعنوان طويل جدًا يتجاوز ثلاثين حرفًا بكل تأكيد";
  assert.ok(sanitizeLabel(long).length <= 30);
});

test("quiet hours are OFF by default and respect market timezone when enabled", () => {
  assert.equal(DEFAULT_QUIET_HOURS.enabled, false);
  // 2026-12-22T23:30:00Z = 2026-12-23T02:30:00+03:00 in Asia/Amman (inside 23:00–08:00)
  const nightAmman = Date.parse("2026-12-22T23:30:00Z");
  // 2026-12-22T10:00:00Z = 2026-12-22T13:00:00+03:00 in Asia/Amman (outside 23:00–08:00)
  const dayAmman = Date.parse("2026-12-22T10:00:00Z");

  assert.equal(isInQuietHours(nightAmman, DEFAULT_QUIET_HOURS), false);
  assert.equal(isInQuietHours(nightAmman, { ...DEFAULT_QUIET_HOURS, enabled: true }), true);
  assert.equal(isInQuietHours(dayAmman, { ...DEFAULT_QUIET_HOURS, enabled: true }), false);
});

test("notify() enforces flags, owner guard, mute, dedupe, throttle, quiet hours, digest, retry, and token pruning", async () => {
  resetNotifyStateForTests();
  const baseEnv = { DINAR_PUSH: "true", DINAR_DEAL_THREAD: "true", DINAR_PUSH_ADMIN: "true", OWNER_IDS: "owner-1" } as NodeJS.ProcessEnv;
  const nightAmman = Date.parse("2026-12-22T23:30:00Z");
  const logs: NotifyLogEntry[] = [];
  const sentMessages: Array<{ tokens: string[]; tag?: string }> = [];

  // 1. Flag off -> disabled, nothing logged or sent
  const [rDisabled] = await notify("deal.message_new", ["u1"], { inquiryId: ID_1 }, { env: {} });
  assert.equal(rDisabled!.outcome, "disabled");
  assert.equal(sentMessages.length, 0);

  // 2. Owner-only admin event blocks non-owner
  const [rForbidden] = await notify("ai.spend_80", ["u1"], {}, {
    env: baseEnv,
    nowMs: nightAmman,
    recordLog: (e) => { logs.push(e); },
  });
  assert.equal(rForbidden!.outcome, "forbidden");

  // 3. Muted category -> muted, no send
  const [rMuted] = await notify("deal.message_new", ["u1"], { inquiryId: ID_1 }, {
    env: baseEnv,
    nowMs: nightAmman,
    isMuted: async () => true,
    recordLog: (e) => { logs.push(e); },
  });
  assert.equal(rMuted!.outcome, "muted");

  // 4. First send with default quiet hours OFF succeeds at 02:30 Amman, retries once, prunes invalid token, forwards tag
  let attempts = 0;
  const prunedTokens: string[] = [];
  const [rSent] = await notify("deal.message_new", ["u1"], { inquiryId: ID_1, listingTitle: "غسالة" }, {
    env: baseEnv,
    nowMs: nightAmman,
    retryDelayMs: 0,
    isMuted: async () => false,
    isThrottled: async () => false,
    getTokens: async () => ["tok-valid-123456789012345", "tok-dead-123456789012345"],
    deleteInvalidTokens: async (_u, bad) => { prunedTokens.push(...bad); },
    recordLog: (e) => { logs.push(e); },
    transport: {
      async send(tokens, msg) {
        attempts += 1;
        if (attempts === 1) throw new Error("transient FCM error");
        sentMessages.push({ tokens, tag: msg.tag });
        return { sent: 1, invalidTokens: ["tok-dead-123456789012345"] };
      },
    },
  });
  assert.equal(rSent!.outcome, "sent");
  assert.equal(attempts, 2);
  assert.equal(rSent!.pruned, 1);
  assert.deepEqual(prunedTokens, ["tok-dead-123456789012345"]);
  assert.equal(sentMessages[0]!.tag, `deal:${ID_1}`);

  // 5a. Second deal message is NOT dropped: updates same tag with count=2
  const updatedTitles: string[] = [];
  const [rSecondMsg] = await notify("deal.message_new", ["u1"], { inquiryId: ID_1 }, {
    env: baseEnv,
    nowMs: nightAmman + 60_000,
    isMuted: async () => false,
    isThrottled: async () => false,
    getTokens: async () => ["tok-valid-123456789012345"],
    transport: { async send(_t, msg) { updatedTitles.push(msg.title); return { sent: 1, invalidTokens: [] }; } },
    recordLog: (e) => { logs.push(e); },
  });
  assert.equal(rSecondMsg!.outcome, "sent");
  assert.equal(updatedTitles[0], "رسالتان جديدتان");
  assert.equal(renderNotification("deal.message_new", { count: 3 }).title, "3 رسائل جديدة");
  assert.equal(renderNotification("deal.message_new", { count: 11 }).title, "11 رسالة جديدة");

  // 5b. Non-collapsible duplicate within 10 min -> deduped
  await notify("deal.agreement_pending", ["u1"], { inquiryId: ID_1 }, {
    env: baseEnv,
    nowMs: nightAmman + 60_000,
    isMuted: async () => false,
    isThrottled: async () => false,
    getTokens: async () => ["tok-valid-123456789012345"],
    transport: { async send() { return { sent: 1, invalidTokens: [] }; } },
    recordLog: (e) => { logs.push(e); },
  });
  const [rDeduped] = await notify("deal.agreement_pending", ["u1"], { inquiryId: ID_1 }, {
    env: baseEnv,
    nowMs: nightAmman + 90_000,
    isMuted: async () => false,
    isThrottled: async () => false,
    recordLog: (e) => { logs.push(e); },
  });
  assert.equal(rDeduped!.outcome, "deduped");

  // 6. Quiet hours ON defers normal event, sends urgent event immediately
  const [rDeferred] = await notify("deal.offer_new", ["u2"], { inquiryId: ID_2 }, {
    env: baseEnv,
    nowMs: nightAmman,
    isMuted: async () => false,
    isThrottled: async () => false,
    getQuietHours: async () => ({ ...DEFAULT_QUIET_HOURS, enabled: true }),
    recordLog: (e) => { logs.push(e); },
  });
  assert.equal(rDeferred!.outcome, "deferred");

  const [rUrgent] = await notify("deal.dispute_opened", ["u2"], { inquiryId: ID_2 }, {
    env: baseEnv,
    nowMs: nightAmman,
    isMuted: async () => false,
    isThrottled: async () => false,
    getQuietHours: async () => ({ ...DEFAULT_QUIET_HOURS, enabled: true }),
    getTokens: async () => ["tok-valid-123456789012345"],
    transport: { async send() { return { sent: 1, invalidTokens: [] }; } },
    recordLog: (e) => { logs.push(e); },
  });
  assert.equal(rUrgent!.outcome, "sent");

  // 7. Throttled -> throttled
  const [rThrottled] = await notify("deal.offer_answered", ["u2"], { inquiryId: ID_2 }, {
    env: baseEnv,
    nowMs: nightAmman,
    isMuted: async () => false,
    isThrottled: async () => true,
    recordLog: (e) => { logs.push(e); },
  });
  assert.equal(rThrottled!.outcome, "throttled");

  // 8. Digest event -> deferred (no Push)
  const [rDigest] = await notify("admin.report_new", ["owner-1"], {}, {
    env: baseEnv,
    nowMs: nightAmman,
    isMuted: async () => false,
    isThrottled: async () => false,
    recordLog: (e) => { logs.push(e); },
  });
  assert.equal(rDigest!.outcome, "deferred");

  // 9. Log entries never leak raw device tokens or text
  const serializedLogs = JSON.stringify(getRecentNotifyLogsForTests());
  assert.doesNotMatch(serializedLogs, /tok-valid|tok-dead|غسالة/);
  assert.ok(logs.length >= 7);

  // 10. Legacy deal template map stays complete
  assert.equal(LEGACY_DEAL_EVENT_MAP.DEAL_MESSAGE, "deal.message_new");
  assert.equal(LEGACY_DEAL_EVENT_MAP.DEAL_REMINDER, "deal.reminder_no_reply");
  assert.equal(LEGACY_DEAL_EVENT_MAP.DEAL_AGREEMENT, "deal.agreement_pending");
  assert.equal(LEGACY_DEAL_EVENT_MAP.DEAL_AGREED, "deal.agreement_confirmed");
  assert.equal(LEGACY_DEAL_EVENT_MAP.DEAL_EXPIRING, "deal.closing_soon");
});
