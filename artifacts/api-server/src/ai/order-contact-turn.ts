/**
 * P2.1b — a party shares their own number with the other party of one order only by explicit,
 * separate consent in their own words (owner decision 04/12). Deterministic; the model never
 * grants consent and never sees a number as text.
 *
 *   «شارك رقمي مع البائع»                 → preview only: which number, which channels, to whom; nothing stored.
 *   «أوافق على مشاركة رقمي مع البائع»      → consent stored for this order (phone; «وواتساب» adds WhatsApp).
 *   «أوقف مشاركة رقمي»                    → withdrawn.
 *
 * Listing-wide «أظهر رقمي للمشترين» stays with seller management (the reviewed product-card consent).
 */
import type { ToolResult } from "./tool-registry";
import { normalizeBuyerText } from "./buyer-turn";
import { orderInView } from "./deal-payment-turn";
import { consentPreviewText, setOrderContactConsent } from "../lib/order-contact-consent";
import { counterpartContact } from "../lib/order-settlement";

type Turn = { tool: string; version: number; result: ToolResult };
type MarketRef = { id: string; countryCode: string; currencyCode: string; minorUnitScale: number };

const MINE = /(?:رقمي|رقم جوالي|رقم هاتفي|رقم تلفوني|رقم موبايلي|واتسابي|واتس اب|واتساب|واتس)/u;
const PLURAL_AUDIENCE = /(?:المشترين|للمشترين|الزباين|للزباين|الكل|للجميع|بالاعلان|في الاعلان)/u;
const CONSENT = /^(?:انا\s+)?(?:اوافق|موافق|وافقت)\s+(?:علي|على)\s+(?:مشاركه|اظهار|عرض|اعطاء)\s/u;
const PREVIEW = /(?:^|\s)(?:شارك|اظهر|اعرض|اعط|اعطي|ابعث|ارسل|خلي|خل)\s/u;
const WITHDRAW = /(?:^|\s)(?:اوقف|وقف|الغ|الغي|اخف|اخفي|احجب|اسحب)\s+(?:مشاركه\s+|موافقتي\s+علي\s+مشاركه\s+)?(?:رقمي|رقم جوالي|رقم هاتفي|واتسابي|واتساب)/u;
const ROLE_WORD = /(?:البائع|المشتري|للبائع|للمشتري)/u;

const notice = (prompt: string, orderId?: string): Turn => ({
  tool: "orderContactConsent",
  version: 1,
  result: { kind: "SURFACE", surface: "CLARIFY", query: {}, listings: [], prompt, ...(orderId ? { resourceId: orderId, resourceIds: [orderId] } : {}) },
});

function channelsIn(text: string) {
  const whatsapp = /(?:واتس|واتساب|واتسابي|واتس اب)/u.test(text);
  const phone = /(?:رقمي|رقم جوالي|رقم هاتفي|رقم تلفوني|رقم موبايلي)/u.test(text) && !/^(?:.*\s)?(?:رقمي)\s+(?:علي|على)\s+(?:الواتس|واتساب)/u.test(text);
  return { phone: phone || !whatsapp, whatsapp };
}

export async function executeOrderContactConsentTurn(input: { conversationId: string; message: string; market: MarketRef; actorId?: string }): Promise<Turn | null> {
  const text = normalizeBuyerText(input.message);
  if (!MINE.test(text) || PLURAL_AUDIENCE.test(text)) return null;
  const consent = CONSENT.test(text);
  const withdraw = !consent && WITHDRAW.test(text);
  const preview = !consent && !withdraw && PREVIEW.test(text) && ROLE_WORD.test(text);
  if (!consent && !withdraw && !preview) return null;
  if (!input.actorId) return notice("سجّل الدخول أولًا؛ مشاركة رقمك تكون داخل طلب لك فقط وبموافقتك.");
  const orderId = await orderInView(input.conversationId, input.actorId, input.market.id, text);
  // «أخفِ رقمي» with no order in view and no other party named is listing management, not this turn.
  if (!orderId && !ROLE_WORD.test(text) && !/(?:^|\s)#?[0-9a-f]{8}(?:\s|$)/iu.test(text)) return null;
  if (!orderId) return notice("أي طلب تقصد؟ افتح الطلب أو اذكر مرجعه المكوّن من 8 خانات؛ رقمك لا يُشارك إلا مع الطرف الآخر في طلب محدد.");
  const view = await counterpartContact({ actorId: input.actorId, orderId, marketId: input.market.id, countryCode: input.market.countryCode });
  const mine = view.myContactSharing;
  const named = text.match(ROLE_WORD)?.[0];
  if (named && (named.includes("البائع") ? "SELLER" : "BUYER") !== mine.recipientRole)
    return notice(`أنت ${mine.recipientRole === "SELLER" ? "المشتري" : "البائع"} في هذا الطلب؛ يمكنك مشاركة رقمك مع ${mine.recipientRole === "SELLER" ? "البائع" : "المشتري"} فقط.`, orderId);

  if (withdraw) {
    await setOrderContactConsent({ actorId: input.actorId, orderId, marketId: input.market.id, phone: false, whatsapp: false, confirmed: false });
    return notice(`أوقفت مشاركة رقمك في هذا الطلب؛ لن يظهر لـ${mine.recipientRole === "SELLER" ? "البائع" : "المشتري"} بعد الآن. تابعا في محادثة الصفقة.`, orderId);
  }
  const channels = channelsIn(text);
  const previewText = consentPreviewText({ number: mine.number, phoneVerified: mine.phoneVerified, ...channels, recipientRole: mine.recipientRole, recipientName: mine.recipientName, orderId });
  if (!mine.number) return notice("لا يوجد رقم هاتف في حسابك لمشاركته.", orderId);
  if (preview) {
    const confirmWords = `أوافق على مشاركة ${channels.phone && channels.whatsapp ? "رقمي وواتساب" : channels.whatsapp ? "واتسابي" : "رقمي"} مع ${mine.recipientRole === "SELLER" ? "البائع" : "المشتري"}`;
    return notice(`${previewText} لم أشارك شيئًا بعد؛ للموافقة اكتب «${confirmWords}».`, orderId);
  }
  try {
    await setOrderContactConsent({ actorId: input.actorId, orderId, marketId: input.market.id, ...channels, confirmed: true });
  } catch (error) {
    const known = error as { expose?: boolean; message?: string };
    if (known.expose) return notice(`${known.message} لم يتغير شيء.`, orderId);
    throw error;
  }
  return notice(`تمت المشاركة بموافقتك. ${previewText}`, orderId);
}
