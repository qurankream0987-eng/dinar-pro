/**
 * My place in the conversation (DINAR_MY_PLACE): share, show or forget the saved place, and «تريد سائقًا؟» after a
 * seller's contact. Nothing is sent to a driver or a business here: the buyer calls, or confirms a request later.
 */
import { and, desc, eq } from "drizzle-orm";
import { aiResultSets, db, offers } from "@workspace/db";
import { ComposedSurfaceSchema, type SurfaceAction } from "@workspace/api-zod/surface-composition";
import { connectEnabled } from "../connect/access-gate";
import { routeConnectIntent } from "../connect/intent-router";
import { forgetPlace, myPlaceEnabled, savedPlace } from "../lib/my-place";
import type { marketFor } from "../lib/markets";
import { driverDirectoryTurn } from "./contact-first-turns";
import { PLACE_FENCE } from "./my-place-instruction";
import { areaCentre, distanceKm } from "./places";
import { normalizeSearch } from "./search-context";
import type { ToolResult } from "./tool-registry";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Turn = { tool: string; version: number; result: ToolResult };
type Input = { conversationId: string; market: Market; actorId?: string; message: string };

const SHARE = /^(?:شارك|احفظ|حدث|حدد|غير|بدل|استخدم|سجل|ضع|حط|خذ)\s+(?:لي\s+)?(?:موقعي|مكاني)(?:\s+(?:الحالي|المحفوظ|الان|عندك|على جاسم))*$/u;
const SHOW = /^(?:(?:اعرض|وريني|شو|ما|وين|اين)\s+(?:هو\s+)?)(?:موقعي|مكاني)(?:\s+(?:المحفوظ|عندك))?$/u;
const FORGET = /^(?:احذف|امسح|انس|الغ|الغي|شيل)\s+(?:موقعي|مكاني)(?:\s+المحفوظ)?$/u;
/** The button's words, or a plain yes right after the question. */
const DRIVER_YES = /^(?:نعم\s+)?(?:اريد|ابي|بدي|ابغي)\s+(?:سائق|سائقا|سواق|مندوب|مندوبا|توصيل|توصيلا)(?:\s+(?:لهذا|لهاذا|لهذه)\s+(?:العرض|المنتج|الشراء))?$/u;
const YES = /^(?:نعم|اي|ايوه|ايوا|اه|تمام|اكيد|yes)$/u;

const say = (prompt: string): Turn => ({
  tool: "myPlace", version: 1,
  result: { kind: "SURFACE", surface: "ADVICE", listings: [], query: { kind: "CONVERSATION" }, advice: { kind: "GROUNDED_ADVICE", scope: "CONVERSATION", authority: "SERVER" }, prompt } as unknown as ToolResult,
});

export async function executeMyPlaceTurn(input: Input): Promise<Turn | null> {
  if (!myPlaceEnabled() || !input.actorId) return null;
  const text = normalizeSearch(input.message).replace(/[،,.!؟?]/gu, " ").replace(/\s+/gu, " ").trim();
  if (FORGET.test(text)) return say((await forgetPlace(input.actorId, "CONVERSATION")) ? "حذفت موقعك المحفوظ، ولن أستخدمه بعد الآن. تقدر تشاركه من جديد متى أردت بقولك «شارك موقعي»." : "لا يوجد موقع محفوظ في حسابك.");
  if (SHARE.test(text) || SHOW.test(text)) {
    const place = await savedPlace(input.actorId);
    return say(`${place ? `موقعك المحفوظ: ${place.label || "نقطة تقريبية لا أعرف اسم منطقتها"}. تقدر تحدّثه من الزر، أو تقول «احذف موقعي».` : "لا يوجد موقع محفوظ في حسابك. إن وافقت أحفظ منطقتك العامة وأستخدمها بدل أن أسألك كل مرة."}\n\n${PLACE_FENCE}`);
  }
  if (!DRIVER_YES.test(text) && !YES.test(text)) return null;
  const [last] = await db.select().from(aiResultSets).where(and(eq(aiResultSets.conversationId, input.conversationId), eq(aiResultSets.marketId, input.market.id))).orderBy(desc(aiResultSets.createdAt)).limit(1);
  const query = last?.query as { kind?: unknown; askedDriver?: unknown } | undefined;
  if (query?.kind !== "SELLER_CONTACT" || query.askedDriver !== true || !last!.resourceIds[0]) return null;
  return driverForListingTurn({ ...input, actorId: input.actorId, listingId: last!.resourceIds[0] });
}

async function driverForListingTurn(input: Input & { actorId: string; listingId: string }): Promise<Turn | null> {
  const [row] = await db.select({ data: offers.data }).from(offers).where(and(eq(offers.id, input.listingId), eq(offers.marketId, input.market.id), eq(offers.status, "PUBLISHED")));
  if (!row) return null;
  const listing = row.data as { title?: unknown; area?: unknown; city?: unknown };
  const from = [listing.area, listing.city].filter((part): part is string => typeof part === "string" && Boolean(part.trim()));
  const pickup = [...new Set(from)].join("، ").slice(0, 80);
  const at = areaCentre(input.market.id, pickup);
  const home = await savedPlace(input.actorId);
  const found = await driverDirectoryTurn({ conversationId: input.conversationId, market: input.market, near: at, exclude: input.actorId });
  const far = at && home ? distanceKm(at, home) : undefined;
  const lead = [
    pickup ? `البائع في ${pickup}` : "البائع لم يحدد منطقته",
    home?.label ? `وأنت في ${home.label}` : "",
    far === undefined ? "" : far < 3 ? "(قريبان من بعض)" : `(نحو ${Math.round(far)} كم بخط مستقيم)`,
  ].filter(Boolean).join(" ") + ".";
  // Businesses joined through Connect that carry things here; each request still has its own review.
  const title = typeof listing.title === "string" ? listing.title.replace(/\s+/gu, " ").slice(0, 60) : "غرض";
  const ask = `ابي توصيل ${title} من ${pickup || "البائع"} الى ${home?.label || "عنواني"}`;
  const routed = connectEnabled() && home?.label ? await routeConnectIntent({ marketId: input.market.id, message: ask }).catch(() => null) : null;
  const businesses = routed?.status === "MATCHED" ? routed.matches.filter((match) => match.via === "TOOL" || match.via === "MANUAL_LINK").slice(0, 3) : [];
  const actions: SurfaceAction[] = [
    ...businesses.map((match, index): SurfaceAction => ({ kind: "SEND", label: `اطلب من ${match.businessName.slice(0, 40)}`, message: `اطلب من ${match.businessName}: ${ask}`, emphasis: "SECONDARY", icon: "TRUCK", testId: `driver-business-${index}` })),
    ...(home ? [] : [{ kind: "SEND", label: "شارك موقعي", message: "شارك موقعي", emphasis: "SECONDARY", icon: "PIN", testId: "driver-share-place" } as SurfaceAction]),
  ];
  const surface = found.result.displaySurface as { sections: unknown[] };
  const result = { ...found.result, displaySurface: ComposedSurfaceSchema.parse({ ...surface, sections: [...surface.sections, ...(actions.length ? [{ type: "actions", items: actions }] : [])] }) } as ToolResult & { prompt?: string };
  result.prompt = `${lead} ${businesses.length ? `نشاطات توصيل مربوطة بجاسم: ${businesses.map((match) => match.businessName).join("، ")}. ` : ""}${businesses.length && !found.result.resourceIds?.length ? "ولا يوجد سائق فردي متاح الآن." : found.result.resourceIds?.length && at ? `${found.result.prompt} الأقرب إلى البائع أولًا.` : found.result.prompt}`;
  return { ...found, result };
}
