/**
 * DINAR_LEAN_TOOLS=on, and every spoken turn with DINAR_FAST_CALLS: a chat turn offers the model only the specialist tools its words could need.
 *
 * Every tool's description is paid input on every message. A specialist group is left out only when
 * neither the message nor the recent talk mentions its subject. Anything unclear keeps every tool:
 * a message not written in Arabic, or one about the user's own things without naming which. This
 * removes offers, never permissions: what may run is still decided when a tool is executed.
 */
import { fastCall } from "./fast-call";
import type { ModelToolDefinition } from "./model-gateway";

const GROUPS: readonly { tools: readonly string[]; words: RegExp }[] = [
  {
    tools: ["readBusinessOverview", "readInventoryAnalysis", "readProactiveBusinessInsights", "readInventory", "readSellerDues", "readBusinessInquiries", "prepareBusinessListingAction", "prepareListingDraft", "requestPublicationReview"],
    words: /متجر|محل|مخزون|بضاع|اعلان|منتجات|ابيع|بيع|مبيع|ربح|ارباح|مستحق|عمول|نشر|انشر|احذف|حذف|اخف|عدل|غير|سعر|نشاط|تجار|زباين|زبون|زبائن|استفسار|كميه|نفد|خلص|مراجع/u,
  },
  {
    tools: ["readOrders", "readFulfillment", "readOrderIssues", "readCart", "prepareCartChange", "reviewCheckout"],
    words: /طلب|توصيل|وصل|يوصل|شحن|سائق|سله|اشتر|شراء|ضيف|اضف|زيد|شيل|دفع|ادفع|كاش|فاتور|مرتجع|رجع|استلم|مشكل|شكو|الغ|احجز|حجز|خذ|اخذ|بدي|اريد|ابي|ابغ/u,
  },
  {
    tools: ["readNegotiationStatus", "prepareNegotiationProposal", "prepareInquiryMessage"],
    words: /فاوض|تفاوض|عرض|سعر|خصم|نزل|ارخص|دينار|كم|راسل|رساله|ابعث|ارسل|اسال|بائع|بايع|تواصل|احكي|رد|وافق|ارفض|رفض/u,
  },
  {
    tools: ["findConnectTools", "useConnectTool", "proposeConnectWorkflow", "readConnectPartnerStatus"],
    words: /ربط|اربط|كونكت|متجر|متاجر|شريك|شركاء|منص|موقع|رابط|حجز|احجز|موعد|https?:/u,
  },
  { tools: ["searchDomains"], words: /دومين|نطاق|موقع|اسم|\.[a-z]{2,}/u },
  {
    tools: ["readPolicy", "readAiUsage", "readMyAccountStatus"],
    words: /سياس|شروط|خصوصي|رسوم|عمول|استرجاع|استرداد|ارجاع|ممنوع|قانون|قواعد|باقه|حصه|حصت|اشتراك|حساب|رصيد|استهلاك|باقي|توثيق|ضمان/u,
  },
];
/** «عندي»، «تبعتي»، «شو صار»: their own things, not named. */
const OWN_THINGS = /عندي|تبع|حقي|حقت|مالي|لي |شو صار|وش صار|شنو صار|كمل|تابع|اكد/u;
const RECENT_MESSAGES = 6;

const fold = (text: string) => text.toLowerCase().replace(/[\u064b-\u0652\u0640]/gu, "").replace(/[أإآ]/gu, "ا").replace(/ة/gu, "ه").replace(/ى/gu, "ي");

export function relevantTools(tools: ModelToolDefinition[], message: string, history: readonly { body: string }[] = [], env: NodeJS.ProcessEnv = process.env): ModelToolDefinition[] {
  if (env.DINAR_LEAN_TOOLS !== "on" && !fastCall(env)) return tools;
  const said = fold(message);
  if (!/[\u0621-\u064a]/u.test(said) || OWN_THINGS.test(`${said} `)) return tools;
  const talk = [said, ...history.slice(-RECENT_MESSAGES).map((row) => fold(row.body))].join("\n");
  const left = new Set(GROUPS.filter((group) => !group.words.test(talk)).flatMap((group) => group.tools));
  return tools.filter((tool) => !left.has(tool.name));
}

/** DINAR_STABLE_PREFIX=on: what every turn sends is sent first and in one order, so the provider's prefix cache reuses more of it. */
export const stablePrefix = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_STABLE_PREFIX === "on";

/**
 * The answer tool first (every turn has it), then the tools no group leaves out, then the groups in one
 * fixed order: two turns that differ in what they offer still open with the same list. Nothing is added or removed.
 */
export function stableToolOrder(tools: ModelToolDefinition[], answerTool: ModelToolDefinition): ModelToolDefinition[] {
  const rank = (tool: ModelToolDefinition) => {
    const group = GROUPS.findIndex((item) => item.tools.includes(tool.name));
    return group < 0 ? (ALWAYS_LAST.has(tool.name) ? GROUPS.length + 1 : 0) : group + 1;
  };
  return [answerTool, ...[...tools].sort((a, b) => rank(a) - rank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))];
}
/** Offered by conditions of their own (a live result set, a question about a place). */
const ALWAYS_LAST = new Set(["compareListings", "getResource", "searchWeb", "findPlaces"]);
