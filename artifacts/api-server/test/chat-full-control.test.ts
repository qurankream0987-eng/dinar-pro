/**
 * Full Jassim control from the conversation, batch 1 (owner request 2026-12-30, DINAR_CHAT_FULL_CONTROL):
 * notifications, smart ads, voice, public city/area and the conversation itself, through real
 * HTTP turns on a disposable database. No model is called: every sentence is resolved by the server.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { conversations, db, markets, pool, users } from "@workspace/db";
import app from "../src/app";
import { getNotificationSettings } from "../src/lib/notify-store";
import { getAdPersonalization } from "../src/lib/ad-interests";
import { recordVoiceConsent, voiceConsent } from "../src/lib/voice-consent";
import { executeSettingsControlTurn } from "../src/ai/settings-control-turn";
import { normalizeControlText } from "../src/ai/product-control-turn";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

process.env.DINAR_CHAT_FULL_CONTROL = "true";
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  await pool.end();
});
let ip = 0;
async function req(path: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(`${origin}/api${path}`, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.51.7.${(ip++ % 250) + 1}` },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const text = await r.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: r.status, data, text, cookie: r.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
async function say(cookie: string, conv: string, message: string) {
  const r = await fetch(`${origin}/api/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie, origin }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
  const raw = await r.text();
  const done = raw
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => {
      try {
        return JSON.parse(l.slice(5));
      } catch {
        return {};
      }
    })
    .find((e: any) => e.type === "complete");
  assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
  const control = (done.assistantMessage?.blocks ?? []).map((x: any) => x.payload?.control).find(Boolean);
  return { control, body: String(done.assistantMessage?.body ?? "") };
}
async function account(name: string) {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const n = `79${String((Date.now() * 3 + 7907 * ip++) % 10_000_000).padStart(7, "0")}`;
  const created = await req("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber: n, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  await req("/account/market", "PATCH", { marketId: "JO" }, created.cookie);
  const conv = (await req("/ai/conversations", "POST", {}, created.cookie)).data;
  return { cookie: created.cookie, id: created.data.user.id as string, conv: (conv.id ?? conv.conversation?.id) as string };
}

test("notifications: one type off and back on, all off, quiet hours, device button", async () => {
  const a = await account("تحكم الإشعارات");
  let turn = await say(a.cookie, a.conv, "جاسم أوقف إشعارات الإعلانات");
  assert.equal(turn.control?.view, "CONTROL_NOTICE");
  assert.match(turn.control.title, /أوقفت إشعارات الإعلانات/);
  let settings = await getNotificationSettings(a.id);
  assert.equal(settings.adsEnabled, false);
  assert.equal(settings.ordersEnabled, true);

  turn = await say(a.cookie, a.conv, "شغّل إشعارات الإعلانات");
  assert.equal((await getNotificationSettings(a.id)).adsEnabled, true);

  turn = await say(a.cookie, a.conv, "أوقف الإشعارات");
  settings = await getNotificationSettings(a.id);
  assert.deepEqual([settings.ordersEnabled, settings.dealsEnabled, settings.adsEnabled, settings.billingEnabled], [false, false, false, false]);
  assert.match(turn.control.title, /أوقفت كل الإشعارات/);

  // «فعّل الإشعارات» brings the types back and offers this device (push may be off on the server).
  turn = await say(a.cookie, a.conv, "جاسم فعّل الإشعارات");
  settings = await getNotificationSettings(a.id);
  assert.deepEqual([settings.ordersEnabled, settings.dealsEnabled, settings.adsEnabled, settings.billingEnabled], [true, true, true, true]);
  assert.ok(turn.control?.view === "DEVICE_ACTION" || turn.control?.view === "CONTROL_NOTICE", JSON.stringify(turn.control));
  if (turn.control.view === "DEVICE_ACTION") assert.equal(turn.control.clientAction.type, "ENABLE_PUSH");

  turn = await say(a.cookie, a.conv, "فعّل أوقات الهدوء من 11 ليلا إلى 7 صباحا");
  settings = await getNotificationSettings(a.id);
  assert.equal(settings.quietHoursEnabled, true);
  assert.equal(settings.quietHoursStart, 23 * 60);
  assert.equal(settings.quietHoursEnd, 7 * 60);
  turn = await say(a.cookie, a.conv, "أوقف أوقات الهدوء");
  assert.equal((await getNotificationSettings(a.id)).quietHoursEnabled, false);

  turn = await say(a.cookie, a.conv, "إعدادات الإشعارات");
  assert.equal(turn.control?.clientAction?.type, "OPEN_NOTIFICATION_SETTINGS");

  // Marketing messages stay with the privacy adapter; a question is not a command.
  turn = await say(a.cookie, a.conv, "أوقف الرسائل التسويقية");
  assert.notEqual(turn.control?.view, "DEVICE_ACTION");
  assert.equal(await executeSettingsControlTurn({ conversationId: a.conv, message: "ما هي الإشعارات؟", actorId: a.id }, normalizeControlText("ما هي الإشعارات؟")), null);
});

test("smart ads, voice, city and area", async () => {
  const a = await account("تحكم الإعلانات");
  await say(a.cookie, a.conv, "أوقف الإعلانات المخصصة");
  assert.equal(await getAdPersonalization(a.id), "OFF");
  await say(a.cookie, a.conv, "شغّل الإعلانات المخصصة");
  assert.equal(await getAdPersonalization(a.id), "ON");
  const cleared = await say(a.cookie, a.conv, "امسح اهتماماتي");
  assert.match(cleared.control.title, /مسحت/);

  await recordVoiceConsent(a.id, true);
  assert.equal((await voiceConsent(a.id)).granted, true);
  await say(a.cookie, a.conv, "أوقف الصوت");
  assert.equal((await voiceConsent(a.id)).granted, false);
  const on = await say(a.cookie, a.conv, "فعّل الصوت");
  assert.equal(on.control?.clientAction?.type, "OPEN_VOICE_SETTINGS");
  assert.equal((await voiceConsent(a.id)).granted, false, "consent needs the notice on the screen");

  await say(a.cookie, a.conv, "غيّر مدينتي إلى إربد");
  await say(a.cookie, a.conv, "غيّر منطقتي إلى الحصن");
  let [row] = await db.select({ city: users.city, area: users.area }).from(users).where(eq(users.id, a.id));
  assert.deepEqual(row, { city: "إربد", area: "الحصن" });
  const refused = await say(a.cookie, a.conv, "غيّر منطقتي إلى https://maps.example.com/x");
  assert.equal(refused.control.tone, "REFUSED");
  [row] = await db.select({ city: users.city, area: users.area }).from(users).where(eq(users.id, a.id));
  assert.equal(row!.area, "الحصن");
});

test("conversation: rename, new, delete asks in the page dialog", async () => {
  const a = await account("تحكم المحادثة");
  const renamed = await say(a.cookie, a.conv, "سمّ المحادثة مشتريات البيت");
  assert.match(renamed.control.title, /غيّرت اسم المحادثة/);
  const [row] = await db.select({ title: conversations.title }).from(conversations).where(eq(conversations.id, a.conv));
  assert.equal(row!.title, "مشتريات البيت");
  assert.equal((await say(a.cookie, a.conv, "محادثة جديدة")).control?.clientAction?.type, "NEW_CONVERSATION");
  const removal = await say(a.cookie, a.conv, "احذف هذه المحادثة");
  assert.equal(removal.control?.clientAction?.type, "DELETE_CONVERSATION");
  assert.equal((await db.select({ id: conversations.id }).from(conversations).where(eq(conversations.id, a.conv))).length, 1, "nothing is deleted from a sentence");
});

test("Connect status and diagnosis answer in the chat; order status stays with its adapter", async () => {
  const a = await account("تحكم كونكت");
  const status = await say(a.cookie, a.conv, "حالة ربط متجري");
  assert.equal(status.control?.view, "CONTROL_NOTICE", status.body);
  assert.match(status.control.title, /لا يوجد نشاط مربوط/);
  const diagnose = await say(a.cookie, a.conv, "جاسم شخّص ربط متجري");
  assert.match(diagnose.control.title, /لا يوجد نشاط مربوط/);
  const order = await say(a.cookie, a.conv, "حالة طلبي");
  assert.doesNotMatch(order.control?.title ?? "", /كونكت|Connect/);
});

test("flag off: nothing is claimed", async () => {
  const a = await account("تحكم مطفأ");
  const off = await executeSettingsControlTurn({ conversationId: a.conv, message: "أوقف إشعارات الطلبات", actorId: a.id }, normalizeControlText("أوقف إشعارات الطلبات"), { DINAR_CHAT_FULL_CONTROL: "false" });
  assert.equal(off, null);
  assert.equal((await getNotificationSettings(a.id)).ordersEnabled, true);
});
