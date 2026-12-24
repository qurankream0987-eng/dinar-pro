/**
 * Batch 1 in the one conversation: requests for quotes (RFQ) and the services request board.
 *
 *   RFQ (buyer)      «أبي عروض أسعار على 500 كرتونة» after a search → a review card of the draft
 *                    (item, quantity, details, up to five suppliers from the latest results) → edits
 *                    by speech («الكمية 300», «التفاصيل: …», «استبعد المورد 2») → «أرسل طلب العروض»
 *                    sends it → «تابع عروض الأسعار» compares the quotes → «تواصل مع المورد 1».
 *   RFQ (seller)     «طلبات التسعير» → the requests sent to them → «سعري للطلب 1: 1.75» or
 *                    «اعتذر عن الطلب 1».
 *   Services         «أحتاج سباك في خلدا» → a review card → «انشر طلب الخدمة»; providers ask
 *                    «طلبات الخدمات» and answer «ردي على طلب الخدمة 1: …»; the requester asks
 *                    «ردود طلب الخدمة», chooses «اختر مقدم الخدمة 1» and may «شارك رقمي مع مقدم الخدمة».
 *
 * Cards are ComposedSurfaces built here from the services' records (lib/rfqs, lib/service-requests);
 * every button sends a sentence back into this conversation, which re-enters the same checks. A
 * draft lives in the conversation's result sets; nothing is sent, published or shared before the
 * user's explicit button or sentence. Detection is narrow so ordinary conversation passes through.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray } from "drizzle-orm";
import { aiResultSets, db, offers, users } from "@workspace/db";
import { ComposedSurfaceSchema, type ComposedSurface } from "@workspace/api-zod/surface-composition";
import { contextualQuery, normalizeSearch } from "./search-context";
import { businessDirectoryTurn } from "./business-directory-turn";
import { businessDirectoryRequest } from "../lib/business-directory";
import type { ToolResult } from "./tool-registry";
import type { marketFor } from "../lib/markets";
import { createRfq, declineRfq, listBuyerRfqs, quoteRfq, RFQ_MAX_SUPPLIERS, sellerRfqInbox } from "../lib/rfqs";
import { chooseServiceProvider, createServiceRequest, myServiceRequests, myServiceResponses, respondToServiceRequest, serviceBoard, serviceRequestResponsesFor } from "../lib/service-requests";
import { inactiveBusinessListingIds, searchMarketplaceListings } from "../lib/marketplace-listings";
import { sellerContactTurn } from "./contact-first-turns";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Turn = { tool: string; version: number; result: ToolResult };
type Input = { conversationId: string; market: Market; actorId?: string; message: string };

const TTL_MS = 30 * 24 * 60 * 60 * 1000;
const testKey = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "x";
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function turn(tool: string, surface: string, prompt: string, displaySurface?: ComposedSurface, extra: Partial<ToolResult> = {}): Turn {
  return {
    tool,
    version: 1,
    result: { kind: "SURFACE", surface: surface as ToolResult["surface"], query: { kind: surface }, listings: [], prompt, ...(displaySurface ? { displaySurface } : {}), ...extra } as ToolResult,
  };
}
const plain = (tool: string, prompt: string) => turn(tool, "CLARIFY", prompt);

async function storeSet(input: Input, kind: string, resourceIds: string[], extra: Record<string, unknown> = {}) {
  const id = randomUUID();
  await db.insert(aiResultSets).values({ id, conversationId: input.conversationId, marketId: input.market.id, query: { kind, ...extra }, resourceIds, expiresAt: new Date(Date.now() + TTL_MS) });
  return id;
}

/** The newest live set of one of `kinds` in this conversation. */
async function latestSet(input: Input, kinds: string[]) {
  const sets = await db
    .select()
    .from(aiResultSets)
    .where(and(eq(aiResultSets.conversationId, input.conversationId), eq(aiResultSets.marketId, input.market.id)))
    .orderBy(desc(aiResultSets.createdAt))
    .limit(30);
  return sets.find((set) => (!set.expiresAt || set.expiresAt.getTime() > Date.now()) && kinds.includes(String((set.query as { kind?: unknown })?.kind ?? "")));
}

/** The newest buyer search results (stored without a kind) in this conversation. */
async function latestSearchSet(input: Input) {
  const sets = await db
    .select()
    .from(aiResultSets)
    .where(and(eq(aiResultSets.conversationId, input.conversationId), eq(aiResultSets.marketId, input.market.id)))
    .orderBy(desc(aiResultSets.createdAt))
    .limit(30);
  return sets.find((set) => (!set.expiresAt || set.expiresAt.getTime() > Date.now()) && (set.query as { kind?: unknown })?.kind === undefined && set.resourceIds.length > 0);
}

// ─── Detection ──────────────────────────────────────────────────────────────

const norm = (message: string) => normalizeSearch(message).replace(/(?<!\d)[.,](?!\d)|[؟?!،]/gu, " ").replace(/\s+/gu, " ").trim();
const WANT = "(?:ابي|ابغي|ابغى|اريد|بدي|ودي|اطلب|ارسل|سوي|اعمل)";
const RFQ_START = new RegExp(`(?:^|\\s)(?:${WANT}\\s+(?:لي\\s+)?(?:طلب\\s+)?عروض\\s+اسعار|طلب\\s+عروض\\s+اسعار(?!\\s+(?:الوارد|الجديد))|${WANT}\\s+(?:لي\\s+)?طلب\\s+تسعير)(?:\\s|$)`, "u");
const RFQ_SEND = /^(?:نعم\s+)?(?:ارسل|ابعث)\s+طلب\s+(?:العروض|عروض\s+الاسعار|التسعير)$/u;
const RFQ_CANCEL = /^(?:الغ|الغي|احذف)\s+طلب\s+(?:العروض|عروض\s+الاسعار|التسعير)$/u;
const RFQ_QTY = /^(?:الكمي[ةه]|العدد)\s+(\d{1,6})$/u;
const RFQ_DETAILS = /^التفاصيل\s*[:：]\s*(.{1,2000})$/su;
const RFQ_DROP = /^(?:استبعد|احذف|شيل)\s+(?:ال)?مورد\s+(\d)$/u;
const RFQ_FOLLOW = /^(?:(?:تابع|قارن|اعرض|وريني|شوف)\s+)?(?:لي\s+)?(?:عروض\s+الاسعار|طلبات?ي?\s+عروض\s+الاسعار|ردود\s+الموردين)$/u;
const RFQ_CONTACT = /^(?:تواصل|اتواصل|كلم)\s+مع\s+(?:ال)?مورد\s+(\d)$/u;
const RFQ_INBOX = /^(?:(?:اعرض|وريني|شوف)\s+)?(?:لي\s+)?(?:طلبات\s+(?:ال)?تسعير|طلبات\s+عروض\s+الاسعار(?:\s+(?:الوارد[ةه]|الجديد[ةه]))?)$/u;
const RFQ_QUOTE = /^(?:سعري|عرضي)\s+(?:لل|ل|عل[ىي]\s+(?:ال)?)?(?:ال)?طلب\s+(\d)\s*[:：]?\s*(\d+(?:\.\d+)?)(?:\s+(?:ملاحظ[ةه]\s*[:：]?\s*)?(.{1,400}))?$/su;
const RFQ_DECLINE = /^(?:اعتذر|اعتذار)\s+(?:عن\s+)?(?:ال)?طلب\s+(\d)$/u;

const TRADES = "(?:سباك|كهربائي|كهربجي|فني\\s+\\S+|نجار|دهان|حداد|منظف(?:[ةه])?|عامل[ةه]?\\s+\\S+|مدرس|معلم|مصور|نقل\\s+عفش|صيانه\\s+\\S+|صيانة\\s+\\S+|تنظيف\\s+\\S+|مكيفات|ميكانيكي)";
const SERVICE_START = new RegExp(`^(?:انا\\s+)?(?:احتاج|ابي|ابغي|ابغى|اريد|بدي|مطلوب|محتاج)\\s+(?:لي\\s+)?(?:واحد\\s+)?${TRADES}(?:\\s|$)|^(?:انشر|اطلب)\\s+(?:لي\\s+)?(?:طلب\\s+)?خدم[ةه]\\s*[:：]?\\s*\\S`, "u");
const WANTS_SOMEONE = /^(?:انا\s+)?(?:احتاج|ابي|ابغي|ابغى|اريد|بدي|محتاج)\s+(?!.*مشروع)/u;
const SERVICE_PUBLISH = /^(?:نعم\s+)?انشر\s+(?:طلب\s+(?:ال)?خدم[ةه]|(?:ال)?مشروع)$/u;
const SERVICE_CANCEL = /^(?:الغ|الغي|احذف)\s+(?:طلب\s+(?:ال)?خدم[ةه]|(?:ال)?مشروع)$/u;
const SERVICE_BUDGET = /^(?:ال)?ميزاني[ةه]\s+(\d+(?:\.\d+)?)$/u;
const SERVICE_BOARD = /^(?:(?:اعرض|وريني|شوف|افتح)\s+)?(?:لي\s+)?(?:طلبات\s+(?:ال)?خدمات|لوح[ةه]\s+(?:ال)?خدمات)$/u;
const SERVICE_REPLY = /^ردي\s+عل[ىي]\s+طلب\s+(?:ال)?خدم[ةه]\s+(\d)\s*[:：]\s*(.{1,1000})$/su;
const SERVICE_FOLLOW = /^(?:(?:تابع|اعرض|وريني|شوف)\s+)?(?:لي\s+)?(?:ردود\s+طلب\s+(?:ال)?خدم[ةه]|طلباتي\s+(?:لل)?خدمات|ردود\s+(?:ال)?خدم[ةه]|ردود\s+(?:ال)?مشروع|(?:ال)?عروض\s+علي\s+(?:ال)?مشروع)$/u;
const SERVICE_CHOOSE = /^(?:اختر|اختار|اعتمد)\s+(?:مقدم\s+(?:ال)?خدم[ةه]|(?:ال)?مستقل)\s+(\d)$/u;
const SERVICE_SHARE = /^شارك\s+رقمي\s+مع\s+(?:مقدم\s+(?:ال)?خدم[ةه]|(?:ال)?مستقل)$/u;
// Freelance projects: service requests in the «digital-services» category, done remotely by default.
const FREELANCE_ROLES = "(?:مصمم|مصممه|مصممة|مبرمج|مطور|مترجم|كاتب\\s+محتوي|مسوق|مونتير|محرر\\s+فيديو|مستقل|فريلانسر)";
const PROJECT_START = new RegExp(`^(?:انا\\s+)?(?:احتاج|ابي|ابغي|ابغى|اريد|بدي|مطلوب|محتاج|عندي|انشر|اطلب)\\s+(?:لي\\s+)?(?:مشروع|(?:واحد\\s+)?${FREELANCE_ROLES})(?:\\s|$|[:：])`, "u");
const PROJECT_BOARD = /^(?:(?:اعرض|وريني|شوف|افتح)\s+)?(?:لي\s+)?(?:مشاريع\s+(?:ال)?عمل\s+(?:ال)?حر|(?:ال)?مشاريع(?:\s+(?:ال)?مفتوح[ةه])?)$/u;
const PROJECT_REPLY = /^ردي\s+عل[ىي]\s+(?:ال)?مشروع\s+(\d)\s*[:：]\s*(.{1,1000})$/su;
const SERVICE_MY_REPLIES = /^(?:(?:اعرض|وريني|شوف)\s+)?(?:لي\s+)?ردودي\s+عل[ىي]\s+(?:طلبات\s+)?(?:ال)?خدمات$/u;

/** Whether a sentence belongs to this module (used before the turn runs, to keep routing narrow). */
export function isRequestTurn(message: string): boolean {
  const text = norm(message);
  return [RFQ_START, RFQ_SEND, RFQ_CANCEL, RFQ_FOLLOW, RFQ_CONTACT, RFQ_INBOX, RFQ_QUOTE, RFQ_DECLINE, SERVICE_START, SERVICE_PUBLISH, SERVICE_CANCEL, SERVICE_BOARD, SERVICE_REPLY, SERVICE_FOLLOW, SERVICE_CHOOSE, SERVICE_SHARE, SERVICE_MY_REPLIES, PROJECT_START, PROJECT_BOARD, PROJECT_REPLY].some((pattern) => pattern.test(text));
}

const errorText = (error: unknown) => ((error as { expose?: boolean }).expose ? (error as Error).message : "تعذر تنفيذ الطلب الآن. لم يتغير شيء.");

// ─── RFQ: buyer draft ───────────────────────────────────────────────────────

type RfqDraft = { kind: "RFQ_DRAFT"; title: string; details: string; quantity: number };

function rfqWhat(message: string): { title: string; quantity: number } {
  const text = norm(message);
  const quantity = Number(text.match(/(\d{1,6})/u)?.[1] ?? 1);
  const rest = text
    .replace(RFQ_START, " ")
    .replace(/(?:^|\s)(?:على|علي|ل|عن|من|لـ)(?=\s)/gu, " ")
    .replace(/\d{1,6}/gu, " ")
    .replace(/(?:^|\s)(?:قطع[ةه]?|حب[ةه]|حبات|وحد[ةه]|وحدات|من|هذول|هذه|هؤلاء|الموردين|البائعين)(?=\s|$)/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  return { title: clip(rest.length >= 3 ? rest : "طلب عروض أسعار", 120), quantity: Math.max(1, Math.min(quantity, 100_000)) };
}

type Supplier = { listingId: string; title: string; sellerName: string; price: string | null };

async function supplierRows(input: Input, listingIds: string[]): Promise<Supplier[]> {
  if (!listingIds.length) return [];
  const inactive = await inactiveBusinessListingIds(input.market.id);
  const rows = await db
    .select({ id: offers.id, sellerId: offers.sellerId, status: offers.status, marketId: offers.marketId, data: offers.data, unitPriceMinor: offers.unitPriceMinor, sellerName: users.displayName, sellerStatus: users.status })
    .from(offers)
    .innerJoin(users, eq(users.id, offers.sellerId))
    .where(inArray(offers.id, listingIds));
  const seen = new Set<string>();
  const out: Supplier[] = [];
  for (const id of listingIds) {
    const row = rows.find((item) => item.id === id);
    if (!row || row.status !== "PUBLISHED" || row.marketId !== input.market.id || row.sellerStatus !== "ACTIVE" || inactive.has(row.id)) continue;
    if (row.sellerId === input.actorId || seen.has(row.sellerId)) continue;
    seen.add(row.sellerId);
    const scale = input.market.minorUnitScale;
    out.push({ listingId: row.id, title: String(row.data.title ?? ""), sellerName: row.sellerName, price: row.unitPriceMinor === null ? null : `${(row.unitPriceMinor / 10 ** scale).toFixed(scale)} ${input.market.currencyCode}` });
    if (out.length === RFQ_MAX_SUPPLIERS) break;
  }
  return out;
}

function rfqDraftSurface(draft: RfqDraft, suppliers: Supplier[]): ComposedSurface {
  return ComposedSurfaceSchema.parse({
    version: 1,
    label: "مراجعة طلب عروض الأسعار",
    size: "MEDIUM",
    state: "PENDING_REVIEW",
    testId: "rfq-review",
    sections: [
      { type: "header", title: "طلب عروض أسعار — مراجعة قبل الإرسال", icon: "SEND", source: "مسودة في هذه المحادثة" },
      {
        type: "facts",
        rows: [
          { label: "المطلوب", value: clip(draft.title, 120), testId: "rfq-review-title" },
          { label: "الكمية", value: String(draft.quantity), testId: "rfq-review-quantity" },
          { label: "التفاصيل", value: clip(draft.details, 120), testId: "rfq-review-details" },
        ],
      },
      {
        type: "options",
        label: `الموردون (${suppliers.length} من ${RFQ_MAX_SUPPLIERS} كحد أقصى)`,
        layout: "LIST",
        items: suppliers.map((supplier, index) => ({
          key: `s${index + 1}-${testKey(supplier.listingId)}`.slice(0, 64),
          title: clip(`${index + 1}. ${supplier.sellerName}`, 120),
          subtitle: clip(`${supplier.title}${supplier.price ? ` — السعر المعلن ${supplier.price}` : ""}`, 240),
          actions: [{ kind: "SEND", label: "استبعد", message: `استبعد المورد ${index + 1}`, emphasis: "QUIET", testId: `rfq-drop-${index + 1}` }],
          testId: `rfq-supplier-${index + 1}`,
        })),
      },
      { type: "notice", tone: "INFO", text: "عدّل بالكلام: «الكمية 300» أو «التفاصيل: …» أو «استبعد المورد 2». لا يُرسل شيء قبل «أرسل طلب العروض». يرى الموردون الطلب دون هويتك، ولا يُنشأ شراء ولا دفع.", testId: "rfq-review-note" },
      {
        type: "actions",
        items: [
          { kind: "SEND", label: "أرسل طلب العروض", message: "أرسل طلب العروض", emphasis: "PRIMARY", icon: "SEND", actionId: "RFQ_SEND", testId: "rfq-send" },
          { kind: "SEND", label: "إلغاء", message: "ألغ طلب العروض", emphasis: "QUIET", actionId: "RFQ_CANCEL", testId: "rfq-cancel" },
        ],
      },
    ],
  });
}

async function showRfqDraft(input: Input, draft: RfqDraft, listingIds: string[], lead: string): Promise<Turn> {
  const suppliers = await supplierRows(input, listingIds);
  if (!suppliers.length) return plain("rfqDraft", "لم يبقَ مورد في المسودة. ابحث عن المنتج ثم قل «أبي عروض أسعار على …» من جديد. لم يُرسل شيء.");
  const ids = suppliers.map((supplier) => supplier.listingId);
  const resultSetId = await storeSet(input, "RFQ_DRAFT", ids, draft);
  return turn("rfqDraft", "RFQ_REVIEW", `${lead} سيُرسل إلى ${suppliers.length} ${suppliers.length === 1 ? "مورد" : "موردين"}: ${suppliers.map((supplier) => supplier.sellerName).join("، ")}. قل «أرسل طلب العروض» للإرسال.`, rfqDraftSurface(draft, suppliers), { resultSetId, resourceIds: ids });
}

async function rfqStart(input: Input & { actorId: string }): Promise<Turn> {
  const search = await latestSearchSet(input);
  if (!search) return plain("rfqDraft", "ابحث أولًا عن المنتج الذي تريده (مثل «ابحث عن كراتين تغليف»)، ثم قل «أبي عروض أسعار على 500 كرتونة» لأرسل الطلب إلى موردي النتائج.");
  const what = rfqWhat(input.message);
  const draft: RfqDraft = { kind: "RFQ_DRAFT", title: what.title, details: clip(input.message.trim(), 2000), quantity: what.quantity };
  return showRfqDraft(input, draft, search.resourceIds.slice(0, 12), "جهزت طلب عروض الأسعار من آخر نتائج بحثك.");
}

async function pendingRfqDraft(input: Input) {
  const set = await latestSet(input, ["RFQ_DRAFT", "RFQ_SENT", "RFQ_CANCELLED"]);
  return set && (set.query as { kind?: string }).kind === "RFQ_DRAFT" ? { set, draft: set.query as RfqDraft } : undefined;
}

// ─── RFQ: follow-up and comparison ─────────────────────────────────────────

async function rfqFollow(input: Input & { actorId: string }, lead = ""): Promise<Turn> {
  const [latest] = await listBuyerRfqs(input.actorId, input.market);
  if (!latest) return plain("rfqStatus", "ليس لديك طلبات عروض أسعار في هذا السوق. ابحث عن منتج ثم قل «أبي عروض أسعار على …».");
  const quoted = latest.suppliers.filter((supplier) => supplier.status === "QUOTED");
  const listingIds = latest.suppliers.map((supplier) => supplier.listingId ?? "").filter(Boolean);
  const resultSetId = await storeSet(input, "RFQ_COMPARISON", listingIds, { rfqId: latest.id });
  const statusText = { PENDING: "بانتظار الرد", QUOTED: "أرسل عرضًا", DECLINED: "اعتذر" } as const;
  const surface = ComposedSurfaceSchema.parse({
    version: 1,
    label: "عروض الأسعار",
    size: "WIDE",
    state: latest.status === "OPEN" ? "READY" : latest.status === "EXPIRED" ? "EXPIRED" : "CONFIRMED",
    testId: "rfq-comparison",
    sections: [
      { type: "header", title: clip(`عروض الأسعار: ${latest.title}`, 120), icon: "CHART", source: `الكمية ${latest.quantity} · ${quoted.length} من ${latest.suppliers.length} ردوا` },
      ...(quoted.length
        ? [{
            type: "table" as const,
            label: "مقارنة العروض (الأرخص أولًا)",
            columns: [
              { key: "seller", label: "المورد", kind: "TEXT" as const },
              { key: "unit", label: "سعر الوحدة", kind: "MONEY" as const },
              { key: "qty", label: "الكمية", kind: "NUMBER" as const },
              { key: "total", label: "الإجمالي", kind: "MONEY" as const },
              { key: "note", label: "ملاحظة", kind: "TEXT" as const },
            ],
            rows: quoted.map((supplier, index) => ({
              key: `q${index + 1}`,
              cells: [
                { display: clip(supplier.sellerName, 120) },
                { display: `${supplier.quote!.unitPrice} ${supplier.quote!.currencyCode}` },
                { display: String(supplier.quote!.quantity), sort: supplier.quote!.quantity },
                { display: `${supplier.quote!.total} ${supplier.quote!.currencyCode}` },
                { display: supplier.quote!.note ? clip(supplier.quote!.note, 120) : null },
              ],
            })),
            source: "أسعار أرسلها الموردون",
          }]
        : [{ type: "notice" as const, tone: "PENDING" as const, text: "لم يصل أي عرض بعد. سأعرض العروض هنا حين يرد الموردون؛ اسأل «تابع عروض الأسعار» في أي وقت.", testId: "rfq-no-quotes" }]),
      {
        type: "options",
        label: "الموردون",
        layout: "LIST",
        items: latest.suppliers.slice(0, 6).map((supplier, index) => ({
          key: `m${index + 1}`,
          title: clip(`${index + 1}. ${supplier.sellerName}`, 120),
          subtitle: statusText[supplier.status],
          subtitleMuted: supplier.status !== "QUOTED",
          ...(supplier.status === "QUOTED" ? { actions: [{ kind: "SEND" as const, label: "تواصل مع المورد", message: `تواصل مع المورد ${index + 1}`, emphasis: "SECONDARY" as const, icon: "PHONE" as const, testId: `rfq-contact-${index + 1}` }] } : {}),
          status: supplier.status,
          testId: `rfq-row-${index + 1}`,
        })),
      },
      { type: "notice", tone: "INFO", text: "العرض سعر يعلنه المورد فقط. تتفق معه مباشرة على التسليم والدفع؛ لم يُنشأ طلب شراء.", testId: "rfq-comparison-note" },
    ],
  });
  const summary = quoted.length
    ? `أرخص عرض: ${quoted[0]!.sellerName} بسعر ${quoted[0]!.quote!.unitPrice} ${quoted[0]!.quote!.currencyCode} للوحدة.`
    : "لم يصل أي عرض بعد.";
  return turn("rfqStatus", "RFQ_STATUS", `${lead}${quoted.length} من ${latest.suppliers.length} موردين ردوا على «${latest.title}». ${summary}`, surface, { resultSetId, resourceIds: listingIds });
}

// ─── RFQ: seller inbox ─────────────────────────────────────────────────────

async function rfqInbox(input: Input & { actorId: string }, lead = ""): Promise<Turn> {
  const inbox = (await sellerRfqInbox(input.actorId, input.market)).slice(0, 6);
  if (!inbox.length) return plain("rfqInbox", "لا توجد طلبات عروض أسعار مرسلة إليك.");
  await storeSet(input, "RFQ_INBOX", inbox.map((row) => row.id));
  const answer = { PENDING: "بانتظار ردك", QUOTED: "أرسلت عرضك", DECLINED: "اعتذرت" } as const;
  const surface = ComposedSurfaceSchema.parse({
    version: 1,
    label: "طلبات التسعير",
    size: "MEDIUM",
    state: "READY",
    testId: "rfq-inbox",
    sections: [
      { type: "header", title: "طلبات عروض أسعار وصلتك", icon: "TAG", source: "مشترون في سوقك؛ دون هوياتهم" },
      {
        type: "options",
        label: "الطلبات",
        layout: "LIST",
        items: inbox.map((row, index) => ({
          key: `r${index + 1}`,
          title: clip(`${index + 1}. ${row.title}`, 120),
          subtitle: clip(`الكمية ${row.quantity} — ${row.details}`, 240),
          badge: { label: row.status === "OPEN" ? answer[row.response.status] : "مغلق", tone: row.response.status === "PENDING" && row.status === "OPEN" ? "WARNING" : "NEUTRAL" },
          ...(row.response.quote ? { facts: [{ label: "عرضك", value: `${row.response.quote.unitPrice} ${row.response.quote.currencyCode} × ${row.response.quote.quantity}` }] } : {}),
          ...(row.status === "OPEN" && row.response.status === "PENDING"
            ? { actions: [{ kind: "SEND" as const, label: "اعتذر", message: `اعتذر عن الطلب ${index + 1}`, emphasis: "QUIET" as const, testId: `rfq-decline-${index + 1}` }] }
            : {}),
          status: row.response.status,
          testId: `rfq-inbox-${index + 1}`,
        })),
      },
      { type: "notice", tone: "INFO", text: "للرد بسعر قل: «سعري للطلب 1: 1.75» ويمكنك إضافة ملاحظة بعد السعر. ترد مرة واحدة على كل طلب.", testId: "rfq-inbox-note" },
    ],
  });
  return turn("rfqInbox", "RFQ_INBOX", `${lead}لديك ${inbox.length} ${inbox.length === 1 ? "طلب عروض أسعار" : "طلبات عروض أسعار"}. ${inbox.filter((row) => row.status === "OPEN" && row.response.status === "PENDING").length} بانتظار ردك.`, surface);
}

async function inboxRfqId(input: Input, place: number) {
  const set = await latestSet(input, ["RFQ_INBOX"]);
  return set?.resourceIds[place - 1];
}

// ─── Services ───────────────────────────────────────────────────────────────

type ServiceDraft = { kind: "SERVICE_DRAFT"; title: string; details: string; area: string | null; budget: string | null; project?: boolean };
const DIGITAL = "digital-services";

function serviceWhat(message: string, project = false): ServiceDraft {
  const raw = message.trim();
  const text = norm(raw);
  const budget = text.match(/(?:بميزاني[ةه]|الميزاني[ةه]|ميزانيتي|ب)\s*(\d+(?:\.\d+)?)\s*(?:دينار|د\s*ا|jod)?(?:\s|$)/u)?.[1] ?? null;
  const area = raw.replace(/\s*(?:بميزاني[ةه]|الميزاني[ةه]|ميزانيتي)\s*\d+(?:[.,]\d+)?.*$/u, "").match(/(?:^|\s)في\s+([^\s،,.؟?]{2,30}(?:\s+[^\s،,.؟?]{2,30})?)/u)?.[1]?.trim() ?? null;
  const title = raw
    .replace(/^(?:أنا\s+|انا\s+)?(?:أحتاج|احتاج|أبي|ابي|أبغى|ابغى|ابغي|أريد|اريد|بدي|مطلوب|محتاج|عندي|انشر|أنشر|اطلب|أطلب)\s+(?:لي\s+)?(?:طلب\s+)?(?:خدمة\s*[:：]?\s*|مشروع(?:\s+عمل\s+حر)?\s*[:：]?\s*)?/u, "")
    .replace(/(?:بميزانية|الميزانية|ميزانيتي)\s*\d+(?:[.,]\d+)?.*$/u, "")
    .trim();
  return { kind: "SERVICE_DRAFT", title: clip(title.length >= 3 ? title : raw, 120), details: clip(raw, 2000), area: area ? clip(area, 80) : project ? "عن بُعد" : null, budget, ...(project ? { project: true } : {}) };
}

function serviceDraftSurface(draft: ServiceDraft, currency: string): ComposedSurface {
  const what = draft.project ? "المشروع" : "طلب الخدمة";
  return ComposedSurfaceSchema.parse({
    version: 1,
    label: `مراجعة ${what}`,
    size: "MEDIUM",
    state: "PENDING_REVIEW",
    testId: "service-review",
    sections: [
      { type: "header", title: draft.project ? "مشروع عمل حر — مراجعة قبل النشر" : "طلب خدمة — مراجعة قبل النشر", icon: draft.project ? "BRIEFCASE" : "SEND", source: "مسودة في هذه المحادثة" },
      {
        type: "facts",
        rows: [
          { label: draft.project ? "المشروع" : "الخدمة", value: clip(draft.title, 120), testId: "service-review-title" },
          { label: "المنطقة", value: draft.area ?? "غير محددة", testId: "service-review-area" },
          { label: "الميزانية", value: draft.budget ? `${draft.budget} ${currency}` : "غير محددة", testId: "service-review-budget" },
          { label: "التفاصيل", value: clip(draft.details, 120), testId: "service-review-details" },
        ],
      },
      { type: "notice", tone: "INFO", text: draft.project ? "يرى المستقلون في سوقك المشروع دون اسمك أو رقمك. عدّل بالكلام: «الميزانية 50» أو «التفاصيل: …». لا يُنشر شيء قبل «انشر المشروع»." : "يرى مقدمو الخدمة في سوقك الطلب دون اسمك أو رقمك. عدّل بالكلام: «الميزانية 30» أو «التفاصيل: …». لا يُنشر شيء قبل «انشر طلب الخدمة».", testId: "service-review-note" },
      {
        type: "actions",
        items: [
          { kind: "SEND", label: `انشر ${what}`, message: `انشر ${what}`, emphasis: "PRIMARY", icon: "SEND", actionId: "SERVICE_PUBLISH", testId: "service-publish" },
          { kind: "SEND", label: "إلغاء", message: draft.project ? "ألغ المشروع" : "ألغ طلب الخدمة", emphasis: "QUIET", actionId: "SERVICE_CANCEL", testId: "service-cancel" },
        ],
      },
    ],
  });
}

async function showServiceDraft(input: Input, draft: ServiceDraft, lead: string): Promise<Turn> {
  const resultSetId = await storeSet(input, "SERVICE_DRAFT", [], draft);
  return turn("serviceDraft", "SERVICE_REQUEST_REVIEW", draft.project ? `${lead} قل «انشر المشروع» لنشره للمستقلين في سوقك.` : `${lead} قل «انشر طلب الخدمة» لنشره لمقدمي الخدمة في سوقك.`, serviceDraftSurface(draft, input.market.currencyCode), { resultSetId });
}

async function pendingServiceDraft(input: Input) {
  const set = await latestSet(input, ["SERVICE_DRAFT", "SERVICE_PUBLISHED", "SERVICE_CANCELLED"]);
  return set && (set.query as { kind?: string }).kind === "SERVICE_DRAFT" ? { set, draft: set.query as ServiceDraft } : undefined;
}

async function serviceBoardTurn(input: Input & { actorId: string }, project = false): Promise<Turn> {
  const board = (await serviceBoard({ viewerId: input.actorId, market: input.market })).filter((row) => !row.mine && (row.categoryId === DIGITAL) === project).slice(0, 6);
  if (!board.length) return plain("serviceBoard", project ? "لا توجد مشاريع عمل حر مفتوحة في سوقك الآن." : "لا توجد طلبات خدمات مفتوحة في سوقك الآن.");
  await storeSet(input, "SERVICE_BOARD", board.map((row) => row.id));
  const surface = ComposedSurfaceSchema.parse({
    version: 1,
    label: project ? "مشاريع العمل الحر" : "طلبات الخدمات",
    size: "MEDIUM",
    state: "READY",
    testId: project ? "project-board" : "service-board",
    sections: [
      { type: "header", title: project ? "مشاريع عمل حر مفتوحة في سوقك" : "طلبات خدمات مفتوحة في سوقك", icon: project ? "BRIEFCASE" : "TAG", source: "دون أسماء أصحابها أو أرقامهم" },
      {
        type: "options",
        label: "الطلبات",
        layout: "LIST",
        items: board.map((row, index) => ({
          key: `b${index + 1}`,
          title: clip(`${index + 1}. ${row.title}`, 120),
          subtitle: clip([row.area ?? row.city, row.budget ? `الميزانية ${row.budget} ${row.currencyCode}` : null, `${row.responses} رد`].filter(Boolean).join(" — "), 240),
          ...(row.responded ? { badge: { label: "رددت", tone: "NEUTRAL" as const } } : {}),
          status: row.responded ? "ANSWERED" : "OPEN",
          testId: `service-board-${index + 1}`,
        })),
      },
      { type: "notice", tone: "INFO", text: project ? "لتقديم عرض قل: «ردي على المشروع 1: أنجزه خلال 3 أيام بـ 40». ترد مرة واحدة على كل مشروع، ولا يرى عرضك إلا صاحبه." : "للرد قل: «ردي على طلب الخدمة 1: أصل خلال ساعة بـ 20». ترد مرة واحدة على كل طلب، ولا يرى ردك إلا صاحب الطلب.", testId: "service-board-note" },
    ],
  });
  return turn("serviceBoard", "SERVICE_BOARD", project ? `في سوقك ${board.length} ${board.length === 1 ? "مشروع مفتوح" : "مشاريع مفتوحة"}.` : `في سوقك ${board.length} ${board.length === 1 ? "طلب خدمة مفتوح" : "طلبات خدمات مفتوحة"}.`, surface);
}

async function serviceFollow(input: Input & { actorId: string }, lead = ""): Promise<Turn> {
  const [latest] = await myServiceRequests(input.actorId, input.market);
  if (!latest) return plain("serviceStatus", "ليس لديك طلبات خدمات في هذا السوق. قل مثلًا «أحتاج سباك في خلدا».");
  const view = await serviceRequestResponsesFor({ requestId: latest.id, requesterId: input.actorId });
  await storeSet(input, "SERVICE_FOLLOW", [latest.id]);
  const surface = ComposedSurfaceSchema.parse({
    version: 1,
    label: "ردود طلب الخدمة",
    size: "MEDIUM",
    state: view.status === "OPEN" ? "READY" : view.status === "EXPIRED" ? "EXPIRED" : "CONFIRMED",
    testId: "service-responses",
    sections: [
      { type: "header", title: clip(`ردود: ${view.title}`, 120), icon: "CHECK", source: `${view.replies.length} رد` },
      ...(view.replies.length
        ? [{
            type: "options" as const,
            label: "مقدمو الخدمة",
            layout: "LIST" as const,
            items: view.replies.slice(0, 6).map((reply, index) => ({
              key: `p${index + 1}`,
              title: clip(`${index + 1}. ${reply.providerName}`, 120),
              subtitle: clip(reply.message, 240),
              ...(reply.price ? { facts: [{ label: "السعر المعروض", value: `${reply.price} ${view.currencyCode}` }] } : {}),
              ...(view.status === "OPEN" ? { actions: [{ kind: "SEND" as const, label: "اختر", message: `اختر مقدم الخدمة ${index + 1}`, emphasis: "SECONDARY" as const, icon: "CHECK" as const, testId: `service-choose-${index + 1}` }] } : {}),
              testId: `service-reply-${index + 1}`,
            })),
          }]
        : [{ type: "notice" as const, tone: "PENDING" as const, text: "لم يرد أحد بعد. اسأل «ردود طلب الخدمة» لاحقًا.", testId: "service-no-replies" }]),
      { type: "notice", tone: "INFO", text: "اختيار مقدم الخدمة يغلق الطلب. رقمك لا يُشارك إلا إذا قلت «شارك رقمي مع مقدم الخدمة».", testId: "service-responses-note" },
    ],
  });
  return turn("serviceStatus", "SERVICE_REQUESTS", `${lead}طلبك «${view.title}» وصله ${view.replies.length} ${view.replies.length === 1 ? "رد" : "ردود"}.`, surface);
}

async function serviceChoiceSurface(providerName: string, shared: boolean): Promise<ComposedSurface> {
  return ComposedSurfaceSchema.parse({
    version: 1,
    label: "مقدم الخدمة المختار",
    size: "COMPACT",
    state: shared ? "CONFIRMED" : "READY",
    testId: "service-chosen",
    sections: [
      { type: "header", title: clip(`اخترت ${providerName}`, 120), icon: "CHECK" },
      {
        type: "notice",
        tone: shared ? "SUCCESS" : "INFO",
        text: shared ? `شاركت رقمك مع ${providerName} وحده، وسيتواصل معك مباشرة. تتفقان على الموعد والسعر بينكما.` : `أُغلق الطلب. ليتواصل معك ${providerName} شارك رقمك معه وحده.`,
        testId: "service-chosen-note",
      },
      ...(shared ? [] : [{ type: "actions" as const, items: [{ kind: "SEND" as const, label: "شارك رقمي مع مقدم الخدمة", message: "شارك رقمي مع مقدم الخدمة", emphasis: "PRIMARY" as const, icon: "PHONE" as const, actionId: "SERVICE_SHARE", testId: "service-share" }] }]),
    ],
  });
}

async function myRepliesTurn(input: Input & { actorId: string }): Promise<Turn> {
  const replies = (await myServiceResponses(input.actorId, input.market)).slice(0, 6);
  if (!replies.length) return plain("serviceReplies", "لم ترد على أي طلب خدمة بعد. قل «طلبات الخدمات» لترى الطلبات المفتوحة.");
  const surface = ComposedSurfaceSchema.parse({
    version: 1,
    label: "ردودي على طلبات الخدمات",
    size: "MEDIUM",
    state: "READY",
    testId: "service-my-replies",
    sections: [
      { type: "header", title: "ردودك على طلبات الخدمات", icon: "CHECK" },
      {
        type: "options",
        label: "ردودك",
        layout: "LIST",
        items: replies.map((reply, index) => ({
          key: `y${index + 1}`,
          title: clip(`${index + 1}. ${reply.title}`, 120),
          subtitle: clip(reply.myMessage, 240),
          badge: { label: reply.chosen ? "اختارك صاحب الطلب" : reply.status === "OPEN" ? "بانتظار الاختيار" : "مغلق", tone: reply.chosen ? "SUCCESS" : "NEUTRAL" },
          ...(reply.requesterPhone
            ? { facts: [{ label: "رقم صاحب الطلب", value: reply.requesterPhone, ltr: true, testId: `service-requester-phone-${index + 1}` }], actions: [{ kind: "CALL" as const, label: "اتصل", phone: reply.requesterPhone, display: reply.requesterPhone, emphasis: "SECONDARY" as const, icon: "PHONE" as const }] }
            : {}),
          status: reply.chosen ? "CHOSEN" : reply.status,
          testId: `service-my-reply-${index + 1}`,
        })),
      },
    ],
  });
  return turn("serviceReplies", "SERVICE_REQUESTS", `لك ${replies.length} ${replies.length === 1 ? "رد" : "ردود"} على طلبات الخدمات؛ اختارك أصحاب ${replies.filter((reply) => reply.chosen).length} منها.`, surface);
}

// ─── Entry ──────────────────────────────────────────────────────────────────

/** Whether this market already has a business or a published service that answers the request. */
async function providerListed(input: Input): Promise<boolean> {
  const directory = businessDirectoryRequest(input.message);
  if (directory && (await businessDirectoryTurn(input.market, directory)).result.resourceIds?.length) return true;
  const found = await searchMarketplaceListings(input.market, { search: contextualQuery(input.message), conversational: true, limit: 5, sponsoredPlacement: false });
  return found.some((listing) => listing.fulfilmentType === "SERVICE" || listing.categoryId === "services" || listing.categoryId === DIGITAL);
}

export async function executeRequestTurn(input: Input): Promise<Turn | null> {
  const text = norm(input.message);
  const ours = isRequestTurn(input.message) || RFQ_QTY.test(text) || RFQ_DETAILS.test(input.message.trim()) || RFQ_DROP.test(text) || SERVICE_BUDGET.test(text);
  if (!ours) return null;
  const draftRfq = await pendingRfqDraft(input);
  const draftService = await pendingServiceDraft(input);
  // Draft edits apply only while a draft is the open one in this conversation.
  const editsOnly = !isRequestTurn(input.message);
  if (editsOnly && !draftRfq && !(draftService && (SERVICE_BUDGET.test(text) || RFQ_DETAILS.test(input.message.trim())))) return null;
  if (!input.actorId) return turn("requestAuth", "AUTH", "سجّل الدخول لتطلب عروض أسعار أو تنشر طلب خدمة أو ترد عليه.");
  const actor = { ...input, actorId: input.actorId };
  try {
    // ── RFQ draft edits ──
    if (draftRfq && (RFQ_QTY.test(text) || RFQ_DETAILS.test(input.message.trim()) || RFQ_DROP.test(text))) {
      const draft = { ...draftRfq.draft };
      let ids = [...draftRfq.set.resourceIds];
      const qty = text.match(RFQ_QTY);
      const details = input.message.trim().match(RFQ_DETAILS);
      const drop = text.match(RFQ_DROP);
      if (qty) draft.quantity = Math.max(1, Math.min(Number(qty[1]), 100_000));
      else if (details) draft.details = clip(details[1]!.trim(), 2000);
      else if (drop) {
        const place = Number(drop[1]);
        if (!ids[place - 1]) return plain("rfqDraft", `لا يوجد مورد رقم ${place} في المسودة.`);
        ids = ids.filter((_, index) => index !== place - 1);
      }
      return showRfqDraft(actor, draft, ids, "عدّلت المسودة.");
    }
    if (draftService && (SERVICE_BUDGET.test(text) || RFQ_DETAILS.test(input.message.trim()))) {
      const draft = { ...draftService.draft };
      const budget = text.match(SERVICE_BUDGET);
      const details = input.message.trim().match(RFQ_DETAILS);
      if (budget) draft.budget = budget[1]!;
      else if (details) draft.details = clip(details[1]!.trim(), 2000);
      return showServiceDraft(actor, draft, "عدّلت طلب الخدمة.");
    }
    // ── RFQ ──
    if (RFQ_SEND.test(text)) {
      if (!draftRfq) return plain("rfqSend", "لا توجد مسودة طلب عروض أسعار لإرسالها في هذه المحادثة. لم يُرسل شيء.");
      const rfq = await createRfq({ buyerId: actor.actorId, market: input.market, title: draftRfq.draft.title, details: draftRfq.draft.details, quantity: draftRfq.draft.quantity, listingIds: draftRfq.set.resourceIds });
      await storeSet(input, "RFQ_SENT", [rfq.id]);
      return rfqFollow(actor, `أرسلت طلب عروض الأسعار إلى ${rfq.suppliers.length} ${rfq.suppliers.length === 1 ? "مورد" : "موردين"}. `);
    }
    if (RFQ_CANCEL.test(text)) {
      if (!draftRfq) return plain("rfqCancel", "لا توجد مسودة طلب عروض أسعار مفتوحة.");
      await storeSet(input, "RFQ_CANCELLED", []);
      return plain("rfqCancel", "ألغيت مسودة طلب عروض الأسعار. لم يُرسل شيء.");
    }
    if (RFQ_FOLLOW.test(text)) return rfqFollow(actor);
    const contact = text.match(RFQ_CONTACT);
    if (contact) {
      const set = await latestSet(input, ["RFQ_COMPARISON"]);
      const listingId = set?.resourceIds[Number(contact[1]) - 1];
      if (!listingId) return plain("rfqContact", "اعرض «عروض الأسعار» أولًا ثم اختر رقم المورد.");
      return sellerContactTurn({ conversationId: input.conversationId, market: input.market, actorId: actor.actorId, listingId });
    }
    if (RFQ_INBOX.test(text)) return rfqInbox(actor);
    const quote = input.message.trim().match(/^(?:سعري|عرضي)\s+(?:لل|ل|على\s+(?:ال)?)?(?:ال)?طلب\s+([0-9٠-٩])\s*[:：]?\s*([0-9٠-٩]+(?:[.,٫][0-9٠-٩]+)?)(?:\s+(?:ملاحظ[ةه]\s*[:：]?\s*)?([\s\S]{1,400}))?$/u);
    if (quote || RFQ_QUOTE.test(text)) {
      const parts = text.match(RFQ_QUOTE)!;
      const rfqId = await inboxRfqId(input, Number(parts[1]));
      if (!rfqId) return plain("rfqQuote", "اعرض «طلبات التسعير» أولًا ثم رد برقم الطلب الظاهر.");
      await quoteRfq({ rfqId, sellerId: actor.actorId, unitPrice: parts[2]!, note: quote?.[3]?.trim() || null });
      return rfqInbox(actor, "أرسلت عرضك للمشتري. ");
    }
    const decline = text.match(RFQ_DECLINE);
    if (decline) {
      const rfqId = await inboxRfqId(input, Number(decline[1]));
      if (!rfqId) return plain("rfqDecline", "اعرض «طلبات التسعير» أولًا ثم اختر رقم الطلب.");
      await declineRfq({ rfqId, sellerId: actor.actorId });
      return rfqInbox(actor, "اعتذرت عن الطلب. ");
    }
    if (RFQ_START.test(text)) return rfqStart(actor);
    // ── Services ──
    if (SERVICE_PUBLISH.test(text)) {
      if (!draftService) return plain("servicePublish", "لا توجد مسودة طلب خدمة لنشرها في هذه المحادثة. لم يُنشر شيء.");
      const created = await createServiceRequest({ requesterId: actor.actorId, market: input.market, categoryId: draftService.draft.project ? DIGITAL : "services", title: draftService.draft.title, details: draftService.draft.details, area: draftService.draft.area, budget: draftService.draft.budget });
      await storeSet(input, "SERVICE_PUBLISHED", [created.id]);
      return serviceFollow(actor, draftService.draft.project ? "نشرت المشروع للمستقلين في سوقك. " : "نشرت طلب الخدمة لمقدمي الخدمة في سوقك. ");
    }
    if (SERVICE_CANCEL.test(text)) {
      if (!draftService) return plain("serviceCancel", "لا توجد مسودة طلب خدمة مفتوحة.");
      await storeSet(input, "SERVICE_CANCELLED", []);
      return plain("serviceCancel", "ألغيت مسودة طلب الخدمة. لم يُنشر شيء.");
    }
    if (SERVICE_BOARD.test(text)) return serviceBoardTurn(actor);
    if (PROJECT_BOARD.test(text)) return serviceBoardTurn(actor, true);
    const projectReply = PROJECT_REPLY.test(text);
    const reply = input.message.trim().match(/^ردي\s+على\s+(?:طلب\s+(?:ال)?خدم[ةه]|(?:ال)?مشروع)\s+([0-9٠-٩])\s*[:：]\s*([\s\S]{1,1000})$/u);
    if (reply || SERVICE_REPLY.test(text) || projectReply) {
      const parts = text.match(projectReply ? PROJECT_REPLY : SERVICE_REPLY)!;
      const set = await latestSet(input, ["SERVICE_BOARD"]);
      const requestId = set?.resourceIds[Number(parts[1]) - 1];
      if (!requestId) return plain("serviceReply", projectReply ? "اعرض «المشاريع» أولًا ثم رد برقم المشروع الظاهر." : "اعرض «طلبات الخدمات» أولًا ثم رد برقم الطلب الظاهر.");
      const message = (reply?.[2] ?? parts[2]!).trim();
      const price = norm(message).match(/(?:^|\s)(?:بـ|ب|بسعر|السعر)\s*(\d+(?:\.\d+)?)(?:\s|$)/u)?.[1] ?? null;
      await respondToServiceRequest({ requestId, providerId: actor.actorId, market: input.market, message, price });
      return serviceBoardTurn(actor, projectReply).then((board) => ({ ...board, result: { ...board.result, prompt: `أرسلت ردك لصاحب الطلب${price ? ` بسعر ${price} ${input.market.currencyCode}` : ""}. ${board.result.prompt ?? ""}`.trim() } }));
    }
    if (SERVICE_FOLLOW.test(text)) return serviceFollow(actor);
    const choose = text.match(SERVICE_CHOOSE);
    if (choose || SERVICE_SHARE.test(text)) {
      const set = await latestSet(input, ["SERVICE_FOLLOW", "SERVICE_CHOSEN"]);
      const requestId = set?.resourceIds[0];
      if (!requestId) return plain("serviceChoose", "اعرض «ردود طلب الخدمة» أولًا ثم اختر رقم مقدم الخدمة.");
      const place = choose ? Number(choose[1]) : Number((set!.query as { place?: number }).place ?? 0);
      if (!place) return plain("serviceShare", "اختر مقدم الخدمة أولًا («اختر مقدم الخدمة 1») ثم شارك رقمك معه.");
      const chosen = await chooseServiceProvider({ requestId, requesterId: actor.actorId, place, shareContact: !choose });
      await storeSet(input, "SERVICE_CHOSEN", [requestId], { place });
      return turn(
        "serviceChoose",
        "SERVICE_REQUESTS",
        chosen.contactShared ? `شاركت رقمك مع ${chosen.providerName} وحده.` : `اخترت ${chosen.providerName} وأغلقت الطلب. لم يُشارك رقمك بعد.`,
        await serviceChoiceSurface(chosen.providerName, chosen.contactShared),
      );
    }
    if (SERVICE_MY_REPLIES.test(text)) return myRepliesTurn(actor);
    // «أريد فني مكيفات»: someone who already offers it here is shown first; the request board is for
    // when nobody does, or when the buyer asks for it by name («اطلب خدمة …», «انشر مشروع …»).
    if (WANTS_SOMEONE.test(text) && (PROJECT_START.test(text) || SERVICE_START.test(text)) && (await providerListed(input))) return null;
    if (PROJECT_START.test(text)) return showServiceDraft(actor, serviceWhat(input.message, true), "جهزت المشروع.");
    if (SERVICE_START.test(text)) return showServiceDraft(actor, serviceWhat(input.message), "جهزت طلب الخدمة.");
  } catch (error) {
    return plain("requestRefused", `${errorText(error)}`);
  }
  return null;
}
