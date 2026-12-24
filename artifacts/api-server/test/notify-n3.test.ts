import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { REVIEWED_PENDING_MIGRATIONS } from "../../../lib/db/src/clone-migration-guard";
import {
  defaultNotificationSettings,
  isOwnerId,
  parseNotificationCommand,
} from "../src/lib/notify-store";
import { notifyDealEvent, setDealPushTransportForTests } from "../src/lib/deal-push";
import { resetNotifyStateForTests } from "../src/lib/notify";

test("default notification settings keep quiet hours OFF and ad.daily_stats OFF", () => {
  const user = defaultNotificationSettings("user-1", { OWNER_IDS: "owner-1, owner-2" } as NodeJS.ProcessEnv);
  assert.equal(user.dealsEnabled, true);
  assert.equal(user.ordersEnabled, true);
  assert.equal(user.adsEnabled, true);
  assert.equal(user.billingEnabled, true);
  assert.equal(user.adDailyStatsEnabled, false);
  assert.equal(user.quietHoursEnabled, false);
  assert.equal(user.quietHoursStart, 23 * 60);
  assert.equal(user.quietHoursEnd, 8 * 60);
  assert.equal(user.timezone, "Asia/Amman");
  assert.equal(user.isOwner, false);

  assert.equal(isOwnerId("owner-1", { OWNER_IDS: "owner-1, owner-2" } as NodeJS.ProcessEnv), true);
  assert.equal(isOwnerId("user-1", { OWNER_IDS: "owner-1, owner-2" } as NodeJS.ProcessEnv), false);
});

test("parseNotificationCommand handles Arabic in-chat settings commands", () => {
  assert.deepEqual(parseNotificationCommand("إعدادات الإشعارات"), { openSettings: true });
  assert.deepEqual(parseNotificationCommand("وقّف إشعارات الإعلانات"), {
    openSettings: true,
    patch: { adsEnabled: false },
  });
  assert.deepEqual(parseNotificationCommand("فعّل ساعات الهدوء"), {
    openSettings: true,
    patch: { quietHoursEnabled: true },
  });
  assert.deepEqual(parseNotificationCommand("وقف ساعات الهدوء"), {
    openSettings: true,
    patch: { quietHoursEnabled: false },
  });
  assert.deepEqual(parseNotificationCommand("اكتم الصفقات"), {
    openSettings: true,
    patch: { dealsEnabled: false },
  });
  assert.deepEqual(parseNotificationCommand("شغّل الطلبات"), {
    openSettings: true,
    patch: { ordersEnabled: true },
  });
  assert.equal(parseNotificationCommand("كم سعر الغسالة؟"), null);
});

test("0123_notification_prefs_log migration matches manifest and reviewed list", () => {
  const sqlPath = resolve(import.meta.dirname, "../../../lib/db/drizzle/0123_notification_prefs_log.sql");
  const sqlText = readFileSync(sqlPath, "utf8");
  const sha = createHash("sha256").update(sqlText).digest("hex");

  assert.equal(REVIEWED_PENDING_MIGRATIONS.filter((item) => item.tag === "0123_notification_prefs_log").length, 1);
  assert.equal(REVIEWED_PENDING_MIGRATIONS.find((item) => item.tag === "0123_notification_prefs_log")?.sha256, sha);

  const manifest = JSON.parse(
    readFileSync(resolve(import.meta.dirname, "../../../lib/db/drizzle/release-manifest.json"), "utf8"),
  ) as Array<{ tag: string; sha256: string }>;
  assert.equal(manifest.filter((item) => item.tag === "0123_notification_prefs_log").length, 1);
  assert.equal(manifest.find((item) => item.tag === "0123_notification_prefs_log")?.sha256, sha);
});

test("in-chat N-3 cards enforce owner-only admin toggle, quiet hours, device disable, and safe links", () => {
  const settingsCard = readFileSync(
    resolve(import.meta.dirname, "../../dinar/src/components/ChatNotificationSettingsCard.tsx"),
    "utf8",
  );
  assert.match(settingsCard, /settings\.isOwner/);
  assert.match(settingsCard, /quietHoursEnabled/);
  assert.match(settingsCard, /إيقاف كل الإشعارات على هذا الجهاز/);
  assert.match(settingsCard, /forgetPushTokenOnLogout/);

  const updatesCard = readFileSync(
    resolve(import.meta.dirname, "../../dinar/src/components/ChatUpdatesSummaryCard.tsx"),
    "utf8",
  );
  assert.match(updatesCard, /safeDeepLink/);
  assert.match(updatesCard, /تحديثات/);

  const promptCard = readFileSync(
    resolve(import.meta.dirname, "../../dinar/src/components/ChatPushPromptCard.tsx"),
    "utf8",
  );
  assert.match(promptCard, /ChatNotificationSettingsCard/);
  assert.match(promptCard, /ChatUpdatesSummaryCard/);
  assert.match(promptCard, /dinar:open-notification-settings/);
});

test("notifyDealEvent respects DINAR_DEAL_THREAD flag for new deal events", async () => {
  resetNotifyStateForTests();
  const prev = process.env.DINAR_DEAL_THREAD;
  try {
    delete process.env.DINAR_DEAL_THREAD;
    const off = await notifyDealEvent("deal.cliq_marked_sent", ["u1"], "11111111-2222-4333-8444-555555555555");
    assert.deepEqual(off, []);
  } finally {
    if (prev === undefined) delete process.env.DINAR_DEAL_THREAD;
    else process.env.DINAR_DEAL_THREAD = prev;
    setDealPushTransportForTests(undefined);
  }
});
