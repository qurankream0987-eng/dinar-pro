import { toast } from "sonner";
import { api } from "@/account/Account";
import { readDeviceLocationOnce } from "@/features/ai/one-time-location";

/** What the user reads before their place is saved. A change here needs a new PLACE_NOTICE_VERSION on the server. */
export const PLACE_NOTICE_VERSION = "place-2026-12-24b";
export const PLACE_NOTICE = [
  "أحفظ موقعًا تقريبيًا واحدًا (بدقة نحو كيلومتر) لأملأ منطقتك عند البيع، وأقترح الأقرب إليك من محلات وسائقين. وإن كنت سائقًا أستعمله لترتيبك حسب قربك.",
  "لا أتتبعك ولا أحفظ أين ذهبت، ولا يرى المستخدمون الآخرون موقعك. اسم منطقتك فقط يصل إلى مزودي الذكاء عند الإجابة، وقد يكونون خارج الأردن.",
  "تحذفه متى شئت من حسابك أو بقولك «احذف موقعي».",
] as const;
export const PLACE_REQUIRED_NOTE = "نحتاج منطقتك لإنشاء الحساب.";
/** Sent for the user after saving inside a conversation, so the interrupted step goes on (server: PLACE_SAVED). */
export const PLACE_SAVED_MESSAGE = "حفظت موقعي، أكمل";

export type Place = { lat: number; lng: number } | { name: string };
export type PlaceView = { place: { label: string; updatedAt: string } | null };
const FAILED = {
  DENIED: "الموقع ممنوع في متصفحك أو جهازك. اسمح به من رمز القفل بجانب عنوان الصفحة، وتأكد أن خدمة الموقع مفعّلة في جهازك، ثم حاول مرة أخرى.",
  UNAVAILABLE: "جهازك لم يستطع تحديد موقعه. تأكد أن خدمة الموقع مفعّلة فيه، ثم حاول مرة أخرى.",
  TIMEOUT: "تأخر جهازك في تحديد الموقع. حاول مرة أخرى.",
} as const;

/**
 * After the user agreed. An area needs no GPS: the quick network reading comes first (a computer
 * usually has nothing else), and the precise one only when that fails. Three decimals name the area.
 */
export async function readPoint(): Promise<Place> {
  let reading = await readDeviceLocationOnce({ enableHighAccuracy: false, timeout: 10_000, maximumAge: 600_000 });
  if (reading.kind === "UNAVAILABLE" || reading.kind === "TIMEOUT") reading = await readDeviceLocationOnce();
  if (reading.kind !== "OK") throw new Error(FAILED[reading.kind]);
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return { lat: round(reading.latitude), lng: round(reading.longitude) };
}
export const areasOf = (country: string) => api(`/place-areas?country=${encodeURIComponent(country)}`) as Promise<{ areas: string[]; optional: boolean }>;
export const storePlace = (point: Place) => api("/account/place", "PUT", { ...point, version: PLACE_NOTICE_VERSION }) as Promise<PlaceView>;

/** At signup the account does not exist yet: the point waits in this page's memory only. */
let waiting: Place | undefined;
export const holdPlace = (point: Place | undefined) => { waiting = point; };
/** Called right after the account is created; a failure never blocks the new account, and the user is told. */
export async function saveHeldPlace(): Promise<void> {
  const point = waiting;
  waiting = undefined;
  if (point) await storePlace(point).catch(() => { toast.error("أُنشئ حسابك، لكن تعذر حفظ منطقتك. شاركها من صفحة حسابك."); });
}
