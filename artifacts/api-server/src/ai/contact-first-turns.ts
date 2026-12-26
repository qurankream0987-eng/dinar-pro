/**
 * Contact-first release — the conversation's three new turns.
 *
 *   SELLER_CONTACT     «تواصل مع البائع» on a listing: the seller's consented numbers (tel:), the
 *                      declared price, the photos, a Jassim message (the existing inquiry review)
 *                      and optional driver discovery. Nothing is bought, reserved or paid.
 *   DRIVER_DIRECTORY   «ابحث عن مندوب توصيل»: registered, approved, available drivers who published
 *                      a number, with their own declared price note. No dispatch, no tracking, no
 *                      guarantee; an empty list says so.
 *   SALE_CONFIRMATION  «تأكيدات البيع»: the actor's own open questions («هل اشتريت…؟» / «هل بعت…؟»),
 *                      answered with Yes/No per question. Two YES answers read only as "reported by
 *                      both"; nothing becomes a completed order, a payment or a delivery.
 *
 * Every card is composed here from server records (lib/seller-contact, lib/driver-directory); the
 * model never writes a number, a price or a status. Detection is deliberately narrow so ordinary
 * conversation keeps reaching the model.
 */
import { directOrderRequestTurn } from "./direct-order-turn";
import { commerceMode } from "../lib/commerce-mode";
import { acceptedPaymentsLabel, NO_PAYMENT_DECLARED_TEXT, OUTSIDE_JASSIM_TEXT, type AcceptedPayments } from "../lib/accepted-payments";
import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { aiResultSets, db } from "@workspace/db";
import { composeEntitySurface } from "@workspace/api-zod/entity-card";
import { ComposedSurfaceSchema, type ComposedSurface, type SurfaceAction } from "@workspace/api-zod/surface-composition";
import { revealSellerContact, listSaleReports, answerSaleReport, type SaleReportView } from "../lib/seller-contact";
import { searchAvailableDrivers } from "../lib/driver-directory";
import { normalizeSearch } from "./search-context";
import { resolveReference } from "./action-foundation";
import type { ToolResult } from "./tool-registry";
import type { marketFor } from "../lib/markets";
import { myPlaceEnabled, savedPlace } from "../lib/my-place";
import type { Point } from "./places";

type Market = Awaited<ReturnType<typeof marketFor>>;
export type Turn = { tool: string; version: number; result: ToolResult };

const TTL_MS = 30 * 24 * 60 * 60 * 1000;
const testKey = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "x";

export const CONTACT_FIRST_NOTE =
  "تتفق مع البائع مباشرة على السعر والكمية وطريقة الدفع والتسليم. جاسم لا يستلم مالًا ولا يضمن التسليم، ولم يُنشأ طلب.";

function notice(prompt: string, surface: "CLARIFY" | "AUTH" = "CLARIFY"): Turn {
  return { tool: "contactFirst", version: 1, result: { kind: "SURFACE", surface, query: {}, listings: [], prompt } };
}

async function storeSet(conversationId: string, marketId: string, kind: string, resourceIds: string[], extra: Record<string, unknown> = {}) {
  const id = randomUUID();
  await db.insert(aiResultSets).values({ id, conversationId, marketId, query: { kind, ...extra }, resourceIds, expiresAt: new Date(Date.now() + TTL_MS) });
  return id;
}

// ─── Detection ──────────────────────────────────────────────────────────────

const CONTACT_SELLER = /(?:^|\s)(?:تواصل|اتواصل|كلم|اكلم|اتصل|اتصال|ابي\s+اتصل|ابي\s+اكلم)\s+(?:مع\s+|ب|على\s+|علي\s+)?(?:ال)?(?:بائع|بايع|بياع|تاجر|معلن)|(?:^|\s)(?:رقم|جوال|هاتف|تلفون)\s+(?:ال)?(?:بائع|بايع|بياع|تاجر|معلن)|contact\s+(?:the\s+)?seller|call\s+(?:the\s+)?seller|seller'?s?\s+(?:phone|number)/u;
const DRIVER_SEARCH = /(?:^|\s)(?:ابحث|دور|ابي|ابغي|اريد|احتاج|اعرض|وريني|في|فيه|هل\s+(?:يوجد|في|فيه))\s+(?:لي\s+)?(?:عن\s+)?(?:ال)?(?:مندوب|مناديب|سائق|سائقين|سواق|موصل|موصلين)\s+(?:ال)?توصيل|(?:^|\s)(?:مناديب|سائقين|سائقي)\s+(?:ال)?توصيل\s+(?:ال)?متاحين|find\s+(?:a\s+)?(?:delivery\s+)?driver|delivery\s+drivers?/u;
// Anchored to the whole message: «تأكيد الشراء» inside a sentence (an order or deal step, e.g.
// «لا أريد مشاركة رقمي قبل تأكيد الشراء») is not a request for the sale-question list.
const SALE_LIST = /^\s*(?:(?:اعرض|وريني|ابي|ابغي|افتح|شوف)\s+)?(?:لي\s+)?(?:تاكيدات|اسئل[هة])\s+(?:ال)?(?:بيع|شراء?|مبيعات)\s*$|^\s*هل\s+(?:اشتريت|بعت)\s*[؟?]?\s*$|^\s*(?:show\s+)?(?:my\s+)?sale\s+confirmations?\s*$/u;
/** «نعم، اشتريته #2» / «لا، لم أبعه #1» — the buttons' own text; # is the question's place. */
const SALE_ANSWER = /^(نعم|لا)[،,]?\s.{0,40}#([1-9])\s*$/u;

const norm = (message: string) => ` ${normalizeSearch(message)} `;

export const isContactSellerRequest = (message: string) => CONTACT_SELLER.test(norm(message)) || CONTACT_SELLER.test(message.toLowerCase());
export const isDriverSearchRequest = (message: string) => DRIVER_SEARCH.test(norm(message)) || DRIVER_SEARCH.test(message.toLowerCase());
export const isSaleConfirmationListRequest = (message: string) => SALE_LIST.test(norm(message)) || SALE_LIST.test(message.toLowerCase());

// ─── Seller contact ─────────────────────────────────────────────────────────

/** The contact card for one listing. Guests are asked to sign in (owner decision 05/12). */
export async function sellerContactTurn(input: { conversationId: string; market: Market; actorId?: string; listingId: string }): Promise<Turn> {
  if (!input.actorId)
    return notice("سجّل الدخول لترى رقم البائع وتتواصل معه؛ البائع وافق على إظهار رقمه للمشترين المسجّلين فقط.", "AUTH");
  let contact: Awaited<ReturnType<typeof revealSellerContact>>;
  try {
    contact = await revealSellerContact({ listingId: input.listingId, buyerId: input.actorId, market: input.market });
  } catch (error) {
    const code = (error as { code?: string }).code;
    // G-12: a paused store / out-of-stock listing answers with the merchant's own message, no number.
    if (code === "STORE_PAUSED" || code === "OUT_OF_STOCK") return notice(`${(error as Error).message} لم أعرض رقم البائع.`);
    return notice(code === "OWN_LISTING" ? "هذا عرضك؛ لا تحتاج إلى التواصل مع نفسك." : "هذا العرض لم يعد متاحًا للتواصل. لم أعرض أي رقم.");
  }
  const surface = sellerContactSurface(contact, input.market);
  const resultSetId = await storeSet(input.conversationId, input.market.id, "SELLER_CONTACT", [contact.listingId], asksDriver(contact) ? { askedDriver: true } : {});
  const price = contact.unitPrice ? `${contact.unitPrice} ${contact.currency}` : "غير معلن";
  return {
    tool: "contactSeller",
    version: 1,
    result: {
      kind: "SURFACE",
      surface: "SELLER_CONTACT",
      resultSetId,
      resourceIds: [contact.listingId],
      resourceId: contact.listingId,
      displaySurface: surface,
      query: { kind: "SELLER_CONTACT", listingId: contact.listingId },
      listings: [],
      prompt: `رقم ${contact.sellerName} لعرض «${contact.title}»: ${contact.phones.map((phone) => phone.display).join("، ")}. السعر المعلن: ${price}. ${paymentSectionText(contact.acceptedPayments)} ${CONTACT_FIRST_NOTE}${asksDriver(contact) ? " تريد سائقًا يوصله لك؟" : ""}`,
    },
  };
}

/** The card's payment line: the seller's declared methods (and shared note), or the owner wording. */
export function paymentSectionText(accepted: AcceptedPayments | undefined): string {
  if (!accepted) return `الدفع والتواصل مع البائع: ${NO_PAYMENT_DECLARED_TEXT}.`;
  const note = accepted.note ? ` معلومة شاركها البائع: ${accepted.note}.` : "";
  return `الدفع والتواصل مع البائع: يقبل البائع ${acceptedPaymentsLabel(accepted)}.${note} ${OUTSIDE_JASSIM_TEXT}`;
}

/** «تريد سائقًا؟» is asked for a thing that can be carried, not for a service or a digital item. */
const asksDriver = (contact: { carried: boolean }) => myPlaceEnabled() && contact.carried;

export function sellerContactSurface(contact: Awaited<ReturnType<typeof revealSellerContact>>, market: Market): ComposedSurface {
  const [primary, ...more] = contact.phones;
  const base = composeEntitySurface({
    version: 1,
    kind: "PRODUCT",
    id: contact.listingId.slice(0, 64),
    name: contact.title || "عرض",
    typeLabel: `البائع: ${contact.sellerName}`.slice(0, 80),
    services: [{ key: "price", name: "السعر المعلن من البائع", price: contact.unitPrice ? `${contact.unitPrice} ${market.currencyCode}` : null }],
    images: contact.images.map((src) => ({ src, alt: contact.title.slice(0, 120) })),
    ...(primary ? { phone: primary, additionalPhones: more.slice(0, 2) } : {}),
    profilePath: `/offers/${contact.listingId}`,
    // Owner rule: a seller's number is never presented as verified («موثق») in JassimAI 1.0.
    verified: false,
  });
  const sections = base.sections.map((section) => {
    if (section.type !== "actions") return section;
    const extra: SurfaceAction[] = [
      { kind: "SEND", label: "راسل البائع عبر جاسم", message: "اسأل البائع هل ما زال متوفرًا", emphasis: "SECONDARY", icon: "SEND", testId: `contact-message-${testKey(contact.listingId)}`, actionId: "MESSAGE_SELLER" },
      ...(asksDriver(contact)
        ? [{ kind: "SEND" as const, label: "نعم، أريد سائقًا", message: "نعم، أريد سائقًا لهذا العرض", emphasis: "SECONDARY" as const, icon: "TRUCK" as const, testId: `contact-driver-yes-${testKey(contact.listingId)}`, actionId: "FIND_DRIVER" }]
        : [{ kind: "SEND" as const, label: "ابحث عن مندوب توصيل", message: "ابحث عن مندوب توصيل", emphasis: "QUIET" as const, icon: "TRUCK" as const, testId: `contact-drivers-${testKey(contact.listingId)}`, actionId: "FIND_DRIVER" }]),
    ];
    return { ...section, items: [...section.items, ...extra] };
  });
  const note = { type: "notice" as const, tone: "INFO" as const, text: CONTACT_FIRST_NOTE, testId: "contact-first-note" };
  // «الدفع والتواصل مع البائع»: only what the seller declared; never an invented method.
  const payment = { type: "notice" as const, tone: "INFO" as const, text: paymentSectionText(contact.acceptedPayments).slice(0, 400), testId: "contact-payment-methods" };
  return ComposedSurfaceSchema.parse({ ...base, testId: `seller-contact-${testKey(contact.listingId)}`, sections: [...sections, payment, note] });
}

/** English ordinals («the first», «second one», «#2», «number 3») in the Arabic form the shared
 *  reference resolver reads («الأول» …), so «contact the seller of the first» names result 1. */
const ENGLISH_ORDINALS: Array<[RegExp, string]> = [
  [/(?:^|\s)(?:the\s+)?(?:first|1st|#\s?1|number\s+1)(?![\p{L}\d])/iu, "الأول"],
  [/(?:^|\s)(?:the\s+)?(?:second|2nd|#\s?2|number\s+2)(?![\p{L}\d])/iu, "الثاني"],
  [/(?:^|\s)(?:the\s+)?(?:third|3rd|#\s?3|number\s+3)(?![\p{L}\d])/iu, "الثالث"],
  [/(?:^|\s)(?:the\s+)?(?:fourth|4th|#\s?4|number\s+4)(?![\p{L}\d])/iu, "الرابع"],
  [/(?:^|\s)(?:the\s+)?(?:fifth|5th|#\s?5|number\s+5)(?![\p{L}\d])/iu, "الخامس"],
];
export function withArabicOrdinal(message: string): string {
  for (const [pattern, arabic] of ENGLISH_ORDINALS) if (pattern.test(message)) return `تواصل مع بائع ${arabic}`;
  return message;
}

/** «تواصل مع البائع» typed in the conversation: the listing named or in focus. */
export async function contactSellerRequestTurn(input: { conversationId: string; market: Market; actorId?: string; message: string }): Promise<Turn> {
  if (!input.actorId) return sellerContactTurn({ ...input, listingId: "" });
  const reference = await resolveReference({ conversationId: input.conversationId, marketId: input.market.id, actorId: input.actorId, message: withArabicOrdinal(input.message) });
  if (!reference) return notice("أي عرض تقصد؟ افتح العرض أو اختر من النتائج، مثل «تواصل مع بائع الأول».");
  return sellerContactTurn({ ...input, listingId: reference.resourceId });
}

// ─── Drivers ────────────────────────────────────────────────────────────────

export async function driverDirectoryTurn(input: { conversationId: string; market: Market; city?: string; near?: Point; exclude?: string }): Promise<Turn> {
  const drivers = await searchAvailableDrivers(input.market, { ...(input.city ? { city: input.city } : {}), ...(input.near ? { near: input.near } : {}), ...(input.exclude ? { exclude: input.exclude } : {}) });
  const header = { type: "header" as const, title: "مندوبو توصيل متاحون الآن", icon: "TRUCK" as const, source: "سائقون مسجّلون في جاسم" };
  const limits = { type: "notice" as const, tone: "INFO" as const, text: "تتفق مع المندوب مباشرة على السعر والموعد. جاسم لا يُسند الطلب ولا يتتبع الشحنة ولا يضمن التسليم.", testId: "driver-directory-limits" };
  if (!drivers.length) {
    const displaySurface = ComposedSurfaceSchema.parse({
      version: 1, label: "مندوبو التوصيل", size: "COMPACT", state: "EMPTY", testId: "driver-directory",
      sections: [header, { type: "notice", tone: "INFO", text: "لا يوجد مندوب توصيل متاح نشر رقمه في سوقك الآن. يمكنك الاتفاق مع البائع على التسليم أو ترتيبه بنفسك.", testId: "driver-directory-empty" }],
    });
    return {
      tool: "findDrivers", version: 1,
      result: { kind: "SURFACE", surface: "DRIVER_DIRECTORY", displaySurface, resourceIds: [], query: { kind: "DRIVER_DIRECTORY", count: 0 }, listings: [], prompt: "لا يوجد مندوب توصيل متاح نشر رقمه في سوقك الآن؛ لم أختلق أي مندوب. يمكنك الاتفاق مع البائع على التسليم." },
    };
  }
  const displaySurface = ComposedSurfaceSchema.parse({
    version: 1, label: "مندوبو التوصيل", size: "WIDE", state: "READY", testId: "driver-directory",
    sections: [
      header,
      {
        type: "options", label: "مندوبو التوصيل", layout: "GRID",
        items: drivers.map((driver) => ({
          key: testKey(driver.id),
          title: driver.name.slice(0, 120),
          subtitle: [driver.vehicle, driver.serviceCity].filter(Boolean).join(" — ").slice(0, 120) || "مندوب توصيل",
          ...(driver.avatar ? { image: { src: driver.avatar, alt: driver.name.slice(0, 120) } } : {}),
          facts: [
            { label: "الهاتف", value: driver.phone.display, ltr: true, emphasis: "STRONG" as const, testId: `driver-phone-${testKey(driver.id)}` },
            { label: "السعر", value: (driver.priceNote ?? "يُتفق عليه مع المندوب").slice(0, 120) },
          ],
          actions: [{ kind: "CALL" as const, label: `اتصل ${driver.phone.display}`.slice(0, 80), phone: driver.phone.e164, display: driver.phone.display, emphasis: "SECONDARY" as const, icon: "PHONE" as const, testId: `driver-call-${testKey(driver.id)}` }],
          status: "AVAILABLE",
          testId: `driver-option-${testKey(driver.id)}`,
        })),
      },
      limits,
    ],
  });
  const resultSetId = await storeSet(input.conversationId, input.market.id, "DRIVER_DIRECTORY", drivers.map((driver) => driver.id));
  return {
    tool: "findDrivers", version: 1,
    result: {
      kind: "SURFACE", surface: "DRIVER_DIRECTORY", resultSetId, resourceIds: drivers.map((driver) => driver.id), displaySurface,
      query: { kind: "DRIVER_DIRECTORY", count: drivers.length }, listings: [],
      prompt: `وجدت ${drivers.length} ${drivers.length === 1 ? "مندوب توصيل متاحًا" : "مندوبي توصيل متاحين"} نشروا أرقامهم. السعر كما أعلنه المندوب؛ تتفق معه مباشرة، وجاسم لا يتتبع ولا يضمن التسليم.`,
    },
  };
}

// ─── Sale confirmation ──────────────────────────────────────────────────────

const answerLabels = (role: SaleReportView["role"], place: number) =>
  role === "BUYER"
    ? { yes: `نعم، اشتريته #${place}`, no: `لا، لم أشترِه #${place}` }
    : { yes: `نعم، بعته #${place}`, no: `لا، لم أبعه #${place}` };

function saleSurface(views: SaleReportView[], title: string): ComposedSurface {
  if (!views.length)
    return ComposedSurfaceSchema.parse({
      version: 1, label: "تأكيدات البيع", size: "COMPACT", state: "EMPTY", testId: "sale-confirmation",
      sections: [{ type: "header", title, icon: "CHECK" }, { type: "notice", tone: "INFO", text: "لا توجد أسئلة بيع أو شراء بانتظارك.", testId: "sale-confirmation-empty" }],
    });
  return ComposedSurfaceSchema.parse({
    version: 1, label: "تأكيدات البيع", size: "WIDE", state: "READY", testId: "sale-confirmation",
    sections: [
      { type: "header", title, icon: "CHECK", source: "إفادة الطرفين فقط" },
      {
        type: "options", label: "تأكيدات البيع", layout: "LIST",
        items: views.map((view, index) => {
          const labels = answerLabels(view.role, index + 1);
          return {
            key: testKey(view.id),
            title: view.question.slice(0, 120),
            subtitle: view.statusText.slice(0, 120),
            facts: [
              { label: "إجابتك", value: view.myAnswer === "YES" ? "نعم" : view.myAnswer === "NO" ? "لا" : "لم تُجب بعد" },
              { label: "تاريخ التواصل", value: view.contactedOn, ltr: true },
            ],
            ...(view.myAnswer
              ? {}
              : {
                  actions: [
                    { kind: "SEND" as const, label: "نعم", message: labels.yes, emphasis: "SECONDARY" as const, icon: "CHECK" as const, actionId: "SALE_YES", testId: `sale-yes-${testKey(view.id)}` },
                    { kind: "SEND" as const, label: "لا", message: labels.no, emphasis: "QUIET" as const, actionId: "SALE_NO", testId: `sale-no-${testKey(view.id)}` },
                  ],
                }),
            status: view.status,
            testId: `sale-report-${testKey(view.id)}`,
          };
        }),
      },
      { type: "notice", tone: "INFO", text: "الإجابة إفادة منك فقط. إن أجاب الطرفان «نعم» تُسجَّل «أفاد الطرفان بالبيع»، ولا يعني ذلك تحققًا من دفع أو استلام. الإجابتان المختلفتان تبقيان غير محسومتين.", testId: "sale-confirmation-note" },
    ],
  });
}

export async function saleConfirmationListTurn(input: { conversationId: string; market: Market; actorId?: string }): Promise<Turn> {
  if (!input.actorId) return notice("سجّل الدخول لترى أسئلة البيع والشراء الخاصة بك.", "AUTH");
  const pending = await listSaleReports({ actorId: input.actorId, marketId: input.market.id, pending: true, limit: 6 });
  // Settled conflicts stay visible to both parties: the answers differ, so the outcome is «غير محسومة».
  const unresolved = (await listSaleReports({ actorId: input.actorId, marketId: input.market.id, limit: 20 }))
    .filter((view) => view.status === "UNRESOLVED")
    .slice(0, 3);
  const views = [...pending, ...unresolved];
  const resultSetId = await storeSet(input.conversationId, input.market.id, "SALE_CONFIRMATION", views.map((view) => view.id), { ownerId: input.actorId });
  return {
    tool: "saleConfirmations", version: 1,
    result: {
      kind: "SURFACE", surface: "SALE_CONFIRMATION", resultSetId, resourceIds: views.map((view) => view.id),
      displaySurface: saleSurface(views, "أسئلة البيع والشراء"),
      query: { kind: "SALE_CONFIRMATION", count: views.length }, listings: [],
      prompt: [
        pending.length ? `لديك ${pending.length} ${pending.length === 1 ? "سؤال" : "أسئلة"} بانتظار إجابتك. أجب بنعم أو لا لكل سؤال.` : "لا توجد أسئلة بيع أو شراء بانتظارك.",
        unresolved.length ? `${unresolved.length === 1 ? "حالة واحدة" : `${unresolved.length} حالات`} غير محسومة لأن إجابتي الطرفين مختلفتان.` : "",
      ].filter(Boolean).join(" "),
    },
  };
}

/** «نعم، اشتريته #2» under the latest SALE_CONFIRMATION card; anything else returns null. */
export async function saleAnswerTurn(input: { conversationId: string; market: Market; actorId?: string; message: string }): Promise<Turn | null> {
  const match = SALE_ANSWER.exec(input.message.trim());
  if (!match || !input.actorId) return null;
  const [latest] = await db
    .select()
    .from(aiResultSets)
    .where(and(eq(aiResultSets.conversationId, input.conversationId), eq(aiResultSets.marketId, input.market.id)))
    .orderBy(desc(aiResultSets.createdAt))
    .limit(1);
  const query = (latest?.query ?? {}) as { kind?: unknown; ownerId?: unknown };
  if (!latest || query.kind !== "SALE_CONFIRMATION" || query.ownerId !== input.actorId) return null;
  const reportId = latest.resourceIds[Number(match[2]) - 1];
  if (!reportId) return notice("هذا السؤال غير موجود في القائمة الحالية.");
  let view: SaleReportView;
  try {
    view = await answerSaleReport({ reportId, actorId: input.actorId, marketId: input.market.id, answer: match[1] === "نعم" ? "YES" : "NO" });
  } catch {
    return notice("هذا السؤال غير موجود في القائمة الحالية.");
  }
  return {
    tool: "saleConfirmations", version: 1,
    result: {
      kind: "SURFACE", surface: "SALE_CONFIRMATION", resourceIds: [view.id],
      displaySurface: saleSurface([view], "سُجّلت إجابتك"),
      query: { kind: "SALE_CONFIRMATION_ANSWER", status: view.status }, listings: [],
      prompt: `سُجّلت إجابتك. الحالة: ${view.statusText}.`,
    },
  };
}

/** The runtime's single entry: the narrow phrases above, else null (the conversation continues). */
export async function executeContactFirstTurn(input: { conversationId: string; market: Market; actorId?: string; message: string }): Promise<Turn | null> {
  const answered = await saleAnswerTurn(input);
  if (answered) return answered;
  if (isSaleConfirmationListRequest(input.message)) return saleConfirmationListTurn(input);
  if (isDriverSearchRequest(input.message)) return driverDirectoryTurn({ ...input, near: await savedPlace(input.actorId) });
  const buying = await directOrderRequestTurn(input);
  if (buying) return buying;
  // In the dormant CHECKOUT mode an order keeps its own consented-contact path (ORDER surface).
  if (commerceMode() === "CONTACT_FIRST" && isContactSellerRequest(input.message)) return contactSellerRequestTurn(input);
  return null;
}
