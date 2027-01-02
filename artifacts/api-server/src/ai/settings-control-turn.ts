/**
 * Settings and account from the one Jassim conversation (owner request 2026-12-30, batch 1 of
 * «تحكّم جاسم الكامل», flag DINAR_CHAT_FULL_CONTROL, off by default):
 *  - notifications: enable on this device (a button: the browser asks only after a tap), turn
 *    every type or one type on or off, quiet hours, open the notification settings card;
 *  - smart (interest-based) ads on or off, and erasing the interests behind them;
 *  - voice: withdraw consent (also ends a live call); giving it opens the settings that show
 *    the consent notice, because consent is only valid with the notice on the screen;
 *  - the account's public city and area;
 *  - conversations: start a new one, rename this one, delete this one (the existing
 *    confirmation dialog asks first, deletion cannot be undone).
 *
 * Each change goes through the same authority the settings screen uses and is reversible from
 * the conversation; nothing here spends money, reaches another person or touches security.
 * Unknown sentences return null so the other adapters and the model see them.
 */
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { ProductControlPayload } from "@workspace/api-zod/conversation-runtime";
import { conversations, db, users } from "@workspace/db";
import { clearAdInterests, setAdPersonalization } from "../lib/ad-interests";
import { endLiveCall } from "../lib/live-call";
import { findPreciseLocationLeak } from "../lib/location-policy";
import { getNotificationSettings, updateNotificationSettings } from "../lib/notify-store";
import { pushEnabled } from "../lib/push";
import { recordVoiceConsent } from "../lib/voice-consent";
import type { ToolResult } from "./tool-registry";

type Turn = { tool: string; version: number; result: ToolResult };
type Input = { conversationId: string; message: string; actorId: string };
type DeviceAction = Extract<ProductControlPayload, { view: "DEVICE_ACTION" }>["clientAction"]["type"];

export const fullControlEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_CHAT_FULL_CONTROL === "true";

// ─── Turn shapes ─────────────────────────────────────────────────────────────

function controlTurn(control: ProductControlPayload, prompt: string): Turn {
  return {
    tool: "productControl",
    version: 1,
    // A device step travels on the notice surface; its control view tells the page what to draw.
    result: { kind: "SURFACE", surface: control.view === "DEVICE_ACTION" ? "CONTROL_NOTICE" : control.view, resultSetId: randomUUID(), prompt, query: {}, listings: [], control: ProductControlPayload.parse(control) },
  };
}
function notice(title: string, lines: string[], tone: "INFO" | "UNAVAILABLE" | "REFUSED" = "INFO", options?: { label: string; message: string }[]): Turn {
  return controlTurn({ view: "CONTROL_NOTICE", tone, title, lines: lines.slice(0, 6), ...(options?.length ? { options: options.slice(0, 6) } : {}) }, [title, ...lines].join(" "));
}
function device(type: DeviceAction, title: string, lines: string[], buttonLabel: string): Turn {
  return controlTurn({ view: "DEVICE_ACTION", clientAction: { type }, title, lines, buttonLabel }, [title, ...lines].join(" "));
}

// ─── Words ───────────────────────────────────────────────────────────────────

const START = String.raw`(?:فعل|فعلي|شغل|شغلي|اسمح|افتح|رجع|ارجع|ابي|ابغي|بدي|اريد|ودي)`;
const STOP = String.raw`(?:اوقف|اوقفي|وقف|الغ|الغي|اطفئ|اطفي|طفي|عطل|امنع|سكر|اقفل|شيل|لا\s+(?:اريد|ابي|ابغي|ترسل))`;
const LEAD = new RegExp(`^(?:(?:${START}|${STOP})\\s+)(?:لي\\s+)?`, "u");
const NOTIFY = String.raw`(?:ال)?(?:اشعارات|تنبيهات|نوتيفيكيشن|notifications)`;
/** Marketing messages to me stay with privacy-turn («أوقف الرسائل التسويقية»). */
const MARKETING = /(?:تسويقيه|ترويجيه|التسويق|الترويج)/u;

const CATEGORY: [keyof Patch, RegExp][] = [
  ["ordersEnabled", /(?:^|\s)(?:ال)?(?:طلبات|طلب|توصيل)(?:\s|$)/u],
  ["dealsEnabled", /(?:^|\s)(?:ال)?(?:عروض\s+(?:ال)?اسعار|عروض|صفقات|تفاوض|مفاوضات|محادثات\s+(?:ال)?بيع)(?:\s|$)/u],
  ["adsEnabled", /(?:^|\s)(?:ال)?(?:اعلانات|حملات|حملاتي|اعلاناتي)(?:\s|$)/u],
  ["billingEnabled", /(?:^|\s)(?:ال)?(?:دفع|مدفوعات|فواتير|اشتراك|الاشتراك|باقتي|باقه)(?:\s|$)/u],
  ["adDailyStatsEnabled", /(?:احصاءات|احصائيات|تقرير|تقارير)\s*(?:ال)?(?:يوميه|اليوم)?/u],
];
const CATEGORY_LABEL: Record<keyof Patch, string> = {
  ordersEnabled: "الطلبات",
  dealsEnabled: "العروض والتفاوض",
  adsEnabled: "الإعلانات",
  billingEnabled: "الدفع والاشتراك",
  adDailyStatsEnabled: "إحصاءات الإعلانات اليومية",
};
type Patch = { ordersEnabled?: boolean; dealsEnabled?: boolean; adsEnabled?: boolean; billingEnabled?: boolean; adDailyStatsEnabled?: boolean };

const QUIET = /(?:اوقات|ساعات|وقت|فتره)\s+(?:ال)?(?:هدوء|راحه|نوم)|(?:^|\s)عدم\s+(?:ال)?ازعاج/u;
const NOTIFICATION_SETTINGS = new RegExp(`^(?:(?:افتح|اعرض|ورني|وريني|شوف)\\s+)?(?:اعدادات|تفضيلات|ضبط)\\s+${NOTIFY}$`, "u");

const SMART_ADS = /(?:ال)?اعلانات\s+(?:ال)?(?:مخصصه|ذكيه|شخصيه|الشخصيه|حسب\s+اهتماماتي)|تخصيص\s+(?:ال)?اعلانات/u;
const CLEAR_INTERESTS = /^(?:امسح|احذف|صفر|نظف|فرغ)\s+(?:كل\s+)?(?:اهتماماتي|اهتمامات\s+(?:ال)?اعلانات|سجل\s+اهتماماتي)$/u;

const VOICE = /(?:^|\s)(?:ال)?(?:صوت|ردود\s+(?:ال)?صوتيه|رسائل\s+(?:ال)?صوتيه|مكالمات\s+(?:ال)?صوتيه|موافقه\s+(?:ال)?صوت)(?:\s|$)/u;

const NEW_CONVERSATION = /^(?:(?:ابدا|افتح|اعمل|سو|ابي|اريد|بدي|ابغي)\s+)?(?:لي\s+)?(?:محادثه|دردشه|شات)\s+جديده$/u;
const DELETE_CONVERSATION = /^(?:احذف|امسح|حذف)\s+(?:هذه\s+|هاي\s+)?(?:ال)?(?:محادثه|دردشه)(?:\s+(?:هذه|هاي|الحاليه))?$/u;
const RENAME_CONVERSATION = /^(?:سم|سمي|غير\s+اسم|غير\s+عنوان|اعد\s+تسميه|عنون)\s+(?:هذه\s+)?(?:ال)?(?:محادثه|دردشه)\s+/u;
const RENAME_RAW = /(?:المحادث[ةه]|محادث[ةه]|الدردش[ةه]|دردش[ةه])(?:\s+(?:هذه|هاي))?\s+(?:إلى|الى|إلي|الي|باسم|ب|اسمها|:)?\s*(.+)$/u;

const PLACE_RAW = /^(?:جاسم[،,\s]+)?(?:غيّ?ر|غير|بدّ?ل|بدل|عدّ?ل|عدل|حدّ?ث|حدث|اجعل|خل(?:ّ|ي)?)\s+(مدينتي|المدين[ةه]|منطقتي|المنطق[ةه]|حيّ?ي)\s+(?:إلى|الى|إلي|الي|ل|لـ|:)?\s*(.+)$/u;

// ─── Time ────────────────────────────────────────────────────────────────────

const HOUR = String.raw`(\d{1,2})(?::(\d{2}))?\s*(صباحا|الصبح|صباح|ص|مساء|مساءا|المسا|م|ليلا|بالليل|الليل|ظهرا|الظهر)?`;
const RANGE = new RegExp(`من\\s+(?:الساعه\\s+)?${HOUR}\\s+(?:الي|لل|ل|حتي|لغايه)\\s*(?:الساعه\\s+)?${HOUR}`, "u");

function minutes(hourText: string, minuteText: string | undefined, part: string | undefined): number | undefined {
  let hour = Number(hourText);
  const minute = minuteText ? Number(minuteText) : 0;
  if (!Number.isInteger(hour) || hour > 24 || minute > 59) return undefined;
  if (part && /^(?:مساء|مساءا|المسا|م|ليلا|بالليل|الليل|ظهرا|الظهر)$/u.test(part)) {
    if (hour === 12 && /ليل/u.test(part)) hour = 0;
    else if (hour < 12) hour += 12;
  } else if (part && hour === 12) hour = 0;
  if (hour === 24) hour = 0;
  return hour * 60 + minute;
}
const clock = (value: number) => {
  const hour = Math.floor(value / 60);
  const minute = value % 60;
  const twelve = hour % 12 === 0 ? 12 : hour % 12;
  const part = hour < 12 ? "صباحًا" : "مساءً";
  return `${twelve}${minute ? `:${String(minute).padStart(2, "0")}` : ""} ${part}`;
};

// ─── Turns ───────────────────────────────────────────────────────────────────

function enablePushTurn(): Turn {
  if (!pushEnabled())
    return notice("الإشعارات غير جاهزة بعد", [
      "إشعارات الجوال لم تُفعَّل في جاسم بعد من جهة الخادم، فلا يمكن تشغيلها على جهازك الآن.",
      "ستصلك الإشعارات داخل المحادثة كالعادة. لم يتغير شيء.",
    ], "UNAVAILABLE", [{ label: "إعدادات الإشعارات", message: "إعدادات الإشعارات" }]);
  return device("ENABLE_PUSH", "تفعيل الإشعارات على هذا الجهاز", [
    "اضغط الزر، وسيسألك المتصفح أو الجوال عن السماح بالإشعارات.",
    "تصلك بعدها تنبيهات الطلبات والعروض والدفع، وتستطيع إيقاف أي نوع منها بكلمة.",
  ], "فعّل الإشعارات");
}

async function settingsLines(actorId: string) {
  const settings = await getNotificationSettings(actorId);
  const onOff = (value: boolean) => (value ? "تعمل" : "متوقفة");
  return [
    `الطلبات: ${onOff(settings.ordersEnabled)} · العروض والتفاوض: ${onOff(settings.dealsEnabled)} · الإعلانات: ${onOff(settings.adsEnabled)} · الدفع والاشتراك: ${onOff(settings.billingEnabled)}.`,
    settings.quietHoursEnabled
      ? `أوقات الهدوء: من ${clock(settings.quietHoursStart)} إلى ${clock(settings.quietHoursEnd)}، والعاجل يصل دائمًا.`
      : "أوقات الهدوء: متوقفة.",
  ];
}

async function categoryTurn(actorId: string, patch: Patch, on: boolean): Promise<Turn> {
  await updateNotificationSettings(actorId, patch);
  const names = (Object.keys(patch) as (keyof Patch)[]).map((key) => CATEGORY_LABEL[key]);
  const all = names.length >= 4;
  const title = all ? (on ? "شغّلت كل الإشعارات" : "أوقفت كل الإشعارات") : `${on ? "شغّلت" : "أوقفت"} إشعارات ${names.join(" و")}`;
  return notice(title, [
    ...(await settingsLines(actorId)),
    on ? "تستطيع إيقافها بكلمة متى شئت." : "تستطيع تشغيلها بكلمة متى شئت، مثل «شغّل إشعارات الطلبات».",
  ], "INFO", on ? [] : [{ label: "تراجع", message: all ? "شغّل كل الإشعارات" : `شغّل إشعارات ${names[0]}` }]);
}

async function quietTurn(actorId: string, text: string, on: boolean): Promise<Turn> {
  if (!on) {
    await updateNotificationSettings(actorId, { quietHoursEnabled: false });
    return notice("أوقفت أوقات الهدوء", ["تصلك الإشعارات في أي وقت."], "INFO", [{ label: "تراجع", message: "فعّل أوقات الهدوء" }]);
  }
  const range = RANGE.exec(text);
  const start = range ? minutes(range[1]!, range[2], range[3]) : undefined;
  const end = range ? minutes(range[4]!, range[5], range[6] ?? (range[3] && /مساء|ليل/u.test(range[3]) ? "صباحا" : undefined)) : undefined;
  if (range && (start === undefined || end === undefined || start === end))
    return notice("لم أفهم الوقت", ["اكتب الوقت هكذا: «فعّل أوقات الهدوء من 11 ليلًا إلى 8 صباحًا». لم يتغير شيء."], "REFUSED");
  await updateNotificationSettings(actorId, { quietHoursEnabled: true, ...(start !== undefined ? { quietHoursStart: start } : {}), ...(end !== undefined ? { quietHoursEnd: end } : {}) });
  const settings = await getNotificationSettings(actorId);
  return notice("فعّلت أوقات الهدوء", [
    `من ${clock(settings.quietHoursStart)} إلى ${clock(settings.quietHoursEnd)} لا تصلك إلا الإشعارات العاجلة، مثل طلب جديد أو فشل دفع.`,
    "غيّر الوقت بكلمة، مثل «أوقات الهدوء من 12 ليلًا إلى 7 صباحًا».",
  ]);
}

async function notificationsTurn(input: Input, text: string): Promise<Turn | null> {
  if (!new RegExp(`(?:^|\\s)${NOTIFY}(?:\\s|$)`, "u").test(text) && !QUIET.test(text)) return null;
  if (MARKETING.test(text)) return null;
  if (NOTIFICATION_SETTINGS.test(text))
    return device("OPEN_NOTIFICATION_SETTINGS", "إعدادات الإشعارات", await settingsLines(input.actorId), "افتح الإعدادات");
  const on = new RegExp(`^${START}(?:\\s|$)`, "u").test(text);
  const off = new RegExp(`^${STOP}(?:\\s|$)`, "u").test(text);
  if (!on && !off) return null;
  if (QUIET.test(text)) return quietTurn(input.actorId, text, on);
  const rest = text.replace(LEAD, "");
  const named = CATEGORY.filter(([, pattern]) => pattern.test(rest)).map(([key]) => key);
  const everything = named.length === 0;
  if (on && everything) {
    // «فعّل الإشعارات»: types the person turned off come back, and this device is offered.
    const settings = await getNotificationSettings(input.actorId);
    if (!settings.ordersEnabled || !settings.dealsEnabled || !settings.adsEnabled || !settings.billingEnabled)
      await updateNotificationSettings(input.actorId, { ordersEnabled: true, dealsEnabled: true, adsEnabled: true, billingEnabled: true });
    return enablePushTurn();
  }
  const keys = everything ? (["ordersEnabled", "dealsEnabled", "adsEnabled", "billingEnabled", "adDailyStatsEnabled"] as const) : named;
  return categoryTurn(input.actorId, Object.fromEntries(keys.map((key) => [key, on])) as Patch, on);
}

async function smartAdsTurn(input: Input, text: string): Promise<Turn | null> {
  if (CLEAR_INTERESTS.test(text)) {
    await clearAdInterests(input.actorId);
    return notice("مسحت اهتماماتك الإعلانية", [
      "لم يعد جاسم يعرف ما بحثت عنه لاختيار الإعلانات، وتبدأ القائمة من جديد.",
      "الإعلانات المخصصة نفسها لم تتغير؛ لإيقافها قل «أوقف الإعلانات المخصصة».",
    ]);
  }
  if (!SMART_ADS.test(text)) return null;
  const on = new RegExp(`^${START}(?:\\s|$)`, "u").test(text);
  const off = new RegExp(`^${STOP}(?:\\s|$)`, "u").test(text);
  if (!on && !off) return null;
  await setAdPersonalization(input.actorId, on ? "ON" : "OFF");
  return on
    ? notice("شغّلت الإعلانات المخصصة", ["يختار جاسم الإعلانات حسب ما تبحث عنه فيه فقط، وتستطيع مسح اهتماماتك بكلمة."], "INFO", [{ label: "أوقفها", message: "أوقف الإعلانات المخصصة" }])
    : notice("أوقفت الإعلانات المخصصة", ["ستبقى ترى إعلانات عامة، لكن لا يختارها جاسم حسب بحثك."], "INFO", [{ label: "امسح اهتماماتي", message: "امسح اهتماماتي" }, { label: "تراجع", message: "شغّل الإعلانات المخصصة" }]);
}

async function voiceTurn(input: Input, text: string): Promise<Turn | null> {
  if (!VOICE.test(text) || /(?:اعلان|منتج|سماعه|مكبر|سماعات)/u.test(text)) return null;
  const on = new RegExp(`^${START}(?:\\s|$)`, "u").test(text);
  const off = new RegExp(`^${STOP}(?:\\s|$)`, "u").test(text);
  if (off) {
    await recordVoiceConsent(input.actorId, false);
    await endLiveCall(input.actorId, undefined).catch(() => false);
    return notice("أوقفت الصوت", [
      "سحبت موافقتك على الصوت: لا رسائل صوتية ولا مكالمات ولا قراءة بصوت عالٍ، وأُنهيت أي مكالمة مفتوحة.",
      "لتشغيله من جديد قل «فعّل الصوت».",
    ]);
  }
  if (on)
    return device("OPEN_VOICE_SETTINGS", "تفعيل الصوت", [
      "الصوت يحتاج موافقتك على نص الموافقة نفسه، فأفتح لك الإعدادات لتقرأه وتوافق بنفسك.",
    ], "افتح إعدادات الصوت");
  return null;
}

async function placeTurn(input: Input): Promise<Turn | null> {
  const match = PLACE_RAW.exec(input.message.trim());
  if (!match) return null;
  const field = /مدين/u.test(match[1]!) ? "city" : "area";
  const value = match[2]!.replace(/^[«"']|[»"'.!؟?]+$/gu, "").trim();
  if (!value || value.length > 60 || /\d{3,}/u.test(value) || findPreciseLocationLeak(value))
    return notice("لم أغيّر المكان", [
      "اكتب اسم المدينة أو المنطقة فقط، بلا رقم بيت أو رابط أو إحداثيات، لأنه يظهر للناس. لم يتغير شيء.",
    ], "REFUSED");
  const [before] = await db.select({ city: users.city, area: users.area }).from(users).where(eq(users.id, input.actorId)).limit(1);
  await db.update(users).set({ [field]: value, updatedAt: new Date() }).where(eq(users.id, input.actorId));
  const label = field === "city" ? "المدينة" : "المنطقة";
  const old = (field === "city" ? before?.city : before?.area) || "فارغة";
  return notice(`غيّرت ${label}`, [`${label} الآن: ${value} (كانت: ${old}).`, "هذا موقعك العام في حسابك، ولا يشمل عنوانك الدقيق."], "INFO", [{ label: "اعرض حسابي", message: "اعرض بيانات حسابي" }]);
}

async function conversationTurn(input: Input, text: string): Promise<Turn | null> {
  if (NEW_CONVERSATION.test(text))
    return device("NEW_CONVERSATION", "محادثة جديدة", ["فتحت لك محادثة جديدة، وتبقى هذه في السجل."], "ابدأ محادثة جديدة");
  if (DELETE_CONVERSATION.test(text))
    return device("DELETE_CONVERSATION", "حذف هذه المحادثة", [
      "الحذف نهائي ولا يمكن التراجع عنه: تُحذف الرسائل والبطاقات كلها.",
      "يسألك جاسم مرة أخرى قبل الحذف.",
    ], "احذف المحادثة");
  if (!RENAME_CONVERSATION.test(text)) return null;
  const raw = input.message.trim().replace(/^جاسم[،,\s]+/u, "");
  const title = RENAME_RAW.exec(raw)?.[1]
    ?.replace(/^[«"']|[»"'.!؟?]+$/gu, "")
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!title || title.length > 80) return notice("لم أغيّر الاسم", ["اكتب الاسم الجديد بعد الكلمة، مثل «سمّ المحادثة مشتريات البيت». لم يتغير شيء."], "REFUSED");
  const [renamed] = await db
    .update(conversations)
    .set({ title })
    .where(and(eq(conversations.id, input.conversationId), eq(conversations.ownerUserId, input.actorId), eq(conversations.kind, "AI")))
    .returning({ id: conversations.id });
  if (!renamed) return null;
  return notice("غيّرت اسم المحادثة", [`اسمها الآن «${title}».`]);
}

/** Pure: a settings request that only an account can hold (a visitor asked it). Starting or deleting the visitor's own chat is not one. */
export function accountSettingAsk(normalizedText: string): boolean {
  const text = normalizedText.replace(/^(?:جاسم|يا\s+جاسم)\s+/u, "").trim();
  if (!text || text.split(" ").length > 16) return false;
  if (RENAME_CONVERSATION.test(text) || CLEAR_INTERESTS.test(text) || NOTIFICATION_SETTINGS.test(text)) return true;
  if (/^(?:غير|بدل|عدل|حدث|اجعل)\s+(?:مدينتي|منطقتي)\s+\S/u.test(text)) return true;
  const switching = new RegExp(`^(?:${START}|${STOP})(?:\\s|$)`, "u").test(text);
  return switching && !MARKETING.test(text) && (new RegExp(`(?:^|\\s)${NOTIFY}(?:\\s|$)`, "u").test(text) || QUIET.test(text) || SMART_ADS.test(text));
}

/** Claims only the settings it can resolve; everything else returns null. */
export async function executeSettingsControlTurn(input: Input, normalizedText: string, env: NodeJS.ProcessEnv = process.env): Promise<Turn | null> {
  if (!fullControlEnabled(env)) return null;
  const text = normalizedText.replace(/^(?:جاسم|يا\s+جاسم)\s+/u, "").trim();
  if (!text || text.split(" ").length > 16) return null;
  return (
    (await conversationTurn(input, text)) ??
    (await notificationsTurn(input, text)) ??
    (await smartAdsTurn(input, text)) ??
    (await voiceTurn(input, text)) ??
    (await placeTurn(input))
  );
}
