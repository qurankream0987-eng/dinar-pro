/**
 * One extra offer, and only when it fits the moment (owner, 2027-01-01: «شخص يريد ان يبحث عن شقه للايجار جاسم
 * يبحث له لكن لا يقول له تريد حد يوصلك… بل في حال كانت الشقه فاضيه بقدر اشوفلك سائقين مناسبين»).
 *
 * Nothing is offered with a search. When the person opens one rental home whose own listing says it is empty
 * or open for viewing, and a verified Jassim Ride driver serves its area, one line offers a ride to see it.
 * The line only says how to ask; nothing is booked. DINAR_FITTING_OFFERS (off by default), and Jassim Ride
 * itself must be on.
 */
import { eq } from "drizzle-orm";
import { db, offers } from "@workspace/db";
import { jassimRideOn, rideDrivers } from "./rides";
import type { marketFor } from "./markets";

type Market = Awaited<ReturnType<typeof marketFor>>;

export const fittingOffersEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_FITTING_OFFERS?.trim().toLowerCase() === "true";

const fold = (raw: string) => raw.replace(/[أإآ]/gu, "ا").replace(/ة/gu, "ه").replace(/ى/gu, "ي").replace(/[\u064B-\u0652\u0640]/gu, "");
const HOME = /(?:^|\s)(?:شقه|شقق|بيت|منزل|استوديو|ستوديو|فيلا|غرفه|ملحق|شاليه|دوبلكس)(?=\s|$)/u;
const RENT = /(?:للايجار|ايجار|الايجار|اجار|للاجار|تاجير|للتاجير|rent)/iu;
/** The listing itself says nobody lives there now, or that it can be seen. */
const EMPTY_OR_VIEWING = /(?:فارغه|فاضيه|فاضي|فارغ|خاليه|خالي|غير مسكونه|جاهزه للسكن|جاهز للسكن|للمعاينه|المعاينه|معاينه|زياره|للزياره)/u;

/** Pure: whether a listing's own words make a ride to see it a fitting offer. */
export function rideToSeeFits(data: { title?: unknown; description?: unknown }): boolean {
  const text = fold(`${String(data.title ?? "")} ${String(data.description ?? "")}`);
  return HOME.test(text) && RENT.test(text) && EMPTY_OR_VIEWING.test(text);
}

/** The one line to add when a person opens this listing, or null. */
export async function fittingOfferLine(market: Market, listingId: string, viewerId: string | undefined): Promise<string | null> {
  if (!fittingOffersEnabled() || !jassimRideOn() || !viewerId) return null;
  const [row] = await db.select({ sellerId: offers.sellerId, marketId: offers.marketId, data: offers.data }).from(offers).where(eq(offers.id, listingId)).limit(1);
  if (!row || row.sellerId === viewerId || row.marketId !== market.id) return null;
  const data = (row.data ?? {}) as { title?: unknown; description?: unknown; city?: unknown; area?: unknown };
  if (!rideToSeeFits(data)) return null;
  const city = String(data.city ?? "").trim();
  const area = String(data.area ?? "").trim() || city;
  if (!area || !(await rideDrivers(market, { city, area })).length) return null;
  return `إذا بدك تروح تعاينها، بقدر أشوفلك سائق معتمد قريب يوصلك. قول «وصلني من» واسم منطقتك ثم «إلى ${area}».`;
}
