/**
 * «نبّهني إذا توفر»: a buyer saves the latest search as a request that «جاسم روح بيع لي» campaigns
 * may match. Two explicit steps: the request shows exactly what will be stored, for how long and
 * who can see it; only the confirmation «أوافق على حفظ طلب التنبيه» saves it. Nothing is inferred
 * from the conversation beyond the search the buyer just ran.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { aiResultSets, db } from "@workspace/db";
import { DEMAND_REQUEST_DISCLOSURE, deleteAllDemandRequests, listDemandRequests, openDemandAlerts, saveDemandRequest } from "../lib/demand-requests";
import { normalizeSearch } from "./search-context";
import type { ToolResult } from "./tool-registry";
import type { marketFor } from "../lib/markets";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Turn = { tool: string; version: 1; result: ToolResult };
const ASK = /^(?:جاسم\s+)?(?:نبهني|بلغني|خبرني|ذكرني)\s+(?:اذا|لو|لما|متى)\s+(?:توفر|توفرت|نزل|نزلت|صار|انضاف|انضافت)/u;
/** The strip above the conversation sends exactly this. */
export const DEMAND_ALERTS_OPEN = "تنبيهاتي";
const OPEN = /^(?:جاسم\s+)?(?:(?:اعرض|افتح|ورني|شوف)\s+)?(?:تنبيهاتي|(?:ال)?تنبيهات)$/u;
const CLEAR = /^(?:جاسم\s+)?(?:احذف|امسح|اوقف|الغ|الغي)\s+(?:كل\s+)?(?:تنبيهاتي|طلبات\s+(?:ال)?تنبيه)$/u;
export const DEMAND_ALERT_CONFIRM = "أوافق على حفظ طلب التنبيه";

async function latestSearch(conversationId: string, marketId: string) {
  const [row] = await db
    .select({ query: aiResultSets.query })
    .from(aiResultSets)
    .where(and(eq(aiResultSets.conversationId, conversationId), eq(aiResultSets.marketId, marketId), sql`coalesce(${aiResultSets.query} ->> 'kind', 'SEARCH') = 'SEARCH'`, sql`coalesce(${aiResultSets.query} ->> 'search', '') <> ''`))
    .orderBy(desc(aiResultSets.createdAt))
    .limit(1);
  const query = row?.query as { search?: string; categoryId?: string | null } | undefined;
  return query?.search ? { search: String(query.search).slice(0, 200), categoryId: query.categoryId ?? undefined } : undefined;
}

const advice = (prompt: string, options?: { label: string; message: string }[]): Turn => ({
  tool: "demandAlert",
  version: 1,
  result: { kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), query: {}, listings: [], prompt, advice: { kind: "CLARIFICATION_REQUIRED", scope: "DINAR_INTERNAL", topic: "DEMAND_ALERT", ...(options ? { options } : {}) } } as ToolResult,
});

/** The matched products as ordinary result cards with the paid label; opening one works as in any search. */
async function openAlerts(actorId: string, market: Market): Promise<Turn> {
  const alerts = await openDemandAlerts(actorId, market);
  if (!alerts.length) {
    const waiting = (await listDemandRequests(actorId)).filter((row) => row.status === "ACTIVE");
    return advice(waiting.length
      ? `لم يظهر عرض مناسب بعد. أنتظر لك: ${waiting.slice(0, 5).map((row) => `«${row.needText}»`).join("، ")}.`
      : "لا توجد لديك تنبيهات. ابحث عمّا تريده، ثم اكتب «نبّهني إذا توفر».");
  }
  const needs = [...new Set(alerts.map((row) => row.need))].slice(0, 3).map((need) => `«${need}»`).join("، ");
  const asked = alerts.every((row) => row.source === "ALERT");
  const paid = alerts.filter((row) => row.listing.isSponsored).length;
  const lead = asked ? `طلبت أن أنبهك عن ${needs}.` : `بحثت سابقًا عن ${needs} ولم تجد ما يناسبك.`;
  const label = !paid ? "" : paid === alerts.length
    ? " من بائعين يدفعون لخدمة «روح بِع لي»، لذلك عليها شارة «ممول»" : ". ما عليه شارة «ممول» دفع بائعه لخدمة «روح بِع لي»";
  return {
    tool: "searchListings",
    version: 1,
    result: {
      kind: "SEARCH",
      query: {
        search: "", category: null, categoryId: null, filters: [], demandRescue: "DEMAND_ALERT",
        buyer: { message: `${lead} ${alerts.length === 1 ? "هذا عرض مناسب" : "هذه عروض مناسبة"}${label}.${asked ? "" : " لإيقاف هذه الاقتراحات اكتب «أخفِ إعلانات روح بيع لي»."}` },
      },
      listings: alerts.map((row) => row.listing),
    },
  };
}

export async function executeDemandAlertTurn(input: { conversationId: string; actorId?: string; market: Market; message: string }): Promise<Turn | null> {
  const text = normalizeSearch(input.message).replace(/[؟?!.،,]/gu, " ").trim();
  const confirming = normalizeSearch(input.message).trim() === normalizeSearch(DEMAND_ALERT_CONFIRM);
  if (OPEN.test(text) || CLEAR.test(text)) {
    if (!input.actorId) return advice("سجّل الدخول أولًا لترى تنبيهاتك.");
    if (OPEN.test(text)) return openAlerts(input.actorId, input.market);
    const deleted = await deleteAllDemandRequests(input.actorId);
    return advice(deleted ? "حذفت طلبات التنبيه المحفوظة وتنبيهاتها. لن أنبهك إلا إذا طلبت من جديد." : "لا توجد لديك طلبات تنبيه محفوظة.");
  }
  if (!confirming && !ASK.test(text)) return null;
  if (!input.actorId) return advice("سجّل الدخول أولًا لأحفظ طلبك وأنبهك إذا توفر.");
  const search = await latestSearch(input.conversationId, input.market.id);
  if (!search) return advice("ابحث أولًا عمّا تريده، ثم اكتب «نبّهني إذا توفر» لأحفظ ذلك الطلب.");
  if (!confirming)
    return advice(`سأحفظ طلبك «${search.search}». ${DEMAND_REQUEST_DISCLOSURE}`, [
      { label: "نعم، احفظ طلبي", message: DEMAND_ALERT_CONFIRM },
      { label: "لا، شكرًا", message: "لا" },
    ]);
  const saved = await saveDemandRequest({ buyerId: input.actorId, market: input.market, needText: search.search, categoryId: search.categoryId, consent: true });
  const until = new Intl.DateTimeFormat("ar", { day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(saved.request.expiresAt));
  return advice(
    `حفظت طلبك «${saved.request.needText}» حتى ${until}. ${saved.notified ? "يوجد الآن عرض مناسب؛ افتحه الآن من الزر." : "سأنبهك داخل جاسم إذا ظهر عرض مناسب."} لن يرى أي بائع هويتك، ويمكنك حذف الطلب بكتابة «احذف تنبيهاتي».`,
    saved.notified ? [{ label: "افتح التنبيه", message: DEMAND_ALERTS_OPEN }] : undefined,
  );
}
