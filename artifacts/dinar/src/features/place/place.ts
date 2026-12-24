import { api } from "@/account/Account";
import { readDeviceLocationOnce } from "@/features/ai/one-time-location";

/** What the user reads before their place is saved. A change here needs a new PLACE_NOTICE_VERSION on the server. */
export const PLACE_NOTICE_VERSION = "place-2026-12-24";
export const PLACE_NOTICE = [
  "أحفظ موقعًا تقريبيًا واحدًا (بدقة نحو كيلومتر) لأملأ منطقتك عند البيع، وأقترح الأقرب إليك من محلات وسائقين. وإن كنت سائقًا أستعمله لترتيبك حسب قربك.",
  "لا أتتبعك ولا أحفظ أين ذهبت، ولا يرى المستخدمون الآخرون موقعك. اسم منطقتك فقط يصل إلى مزودي الذكاء عند الإجابة، وقد يكونون خارج الأردن.",
  "الموافقة اختيارية. تحذفه متى شئت من حسابك أو بقولك «احذف موقعي».",
] as const;
/** Sent for the user after saving inside a conversation, so the interrupted step goes on (server: PLACE_SAVED). */
export const PLACE_SAVED_MESSAGE = "حفظت موقعي، أكمل";

type Point = { lat: number; lng: number };
export type PlaceView = { place: { label: string; updatedAt: string } | null };
const FAILED = {
  DENIED: "المتصفح منع الوصول إلى الموقع. اسمح به من إعدادات المتصفح، أو أكمل بدونه.",
  UNAVAILABLE: "تعذر تحديد موقعك الآن. أكمل بدونه وشاركه لاحقًا.",
  TIMEOUT: "تأخر تحديد الموقع. حاول مرة أخرى أو أكمل بدونه.",
} as const;

/** One reading, after the user agreed. Three decimals are enough to name the area. */
export async function readPoint(): Promise<Point> {
  const reading = await readDeviceLocationOnce();
  if (reading.kind !== "OK") throw new Error(FAILED[reading.kind]);
  const round = (value: number) => Math.round(value * 1000) / 1000;
  return { lat: round(reading.latitude), lng: round(reading.longitude) };
}
export const storePlace = (point: Point) => api("/account/place", "PUT", { ...point, version: PLACE_NOTICE_VERSION }) as Promise<PlaceView>;

/** At signup the account does not exist yet: the point waits in this page's memory only. */
let waiting: Point | undefined;
export const holdPlace = (point: Point | undefined) => { waiting = point; };
/** Called right after the account is created; a failure never blocks the new account. */
export async function saveHeldPlace(): Promise<void> {
  const point = waiting;
  waiting = undefined;
  if (point) await storePlace(point).catch(() => undefined);
}
