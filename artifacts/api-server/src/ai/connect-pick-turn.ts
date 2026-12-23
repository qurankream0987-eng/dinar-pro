/**
 * Connect shopping P1 (DINAR_CONNECT_PICK): the conversation turn for «اختر هذا» / «أريد الثاني» on
 * Connect results, and for the answers to what the store's order tool still needs.
 */
import { randomUUID } from "node:crypto";
import { connectEnabled } from "../connect/access-gate";
import { publicBasketFlag } from "../connect/conversation";
import { answerPick, connectMultiItemEnabled, connectPickEnabled, startMultiPick, isPickCancel, latestResultSet, parsePick, pickSource, startPick, type PickOutcome, type PickState } from "../connect/pick";
import type { ConnectMarket } from "../connect/partners";
import type { ToolResult } from "./tool-registry";
import { orderSummarySurface } from "../connect/order-summary";

type Turn = { tool: string; version: number; result: ToolResult };

const REFUSALS: Record<string, string> = {
  LIVE_MODE_REQUIRED: "هذا المتجر لم يفعّل الطلبات الحقيقية بعد، فلم أرسل شيئًا.",
  RATE_LIMITED: "أرسلت طلبات كثيرة خلال الساعة الأخيرة. حاول بعد قليل. لم أرسل شيئًا.",
  TOOL_NOT_AVAILABLE: "هذا المتجر لم يعد يقبل هذا الطلب عبر جاسم.",
};

const state = (pick: PickState) => ({ ...pick }) as unknown as Record<string, unknown>;

function advice(prompt: string, query: Record<string, unknown>, options?: { label: string; message: string }[]): Turn {
  return {
    tool: "connectPick",
    version: 1,
    result: { kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), query, listings: [], prompt, advice: { kind: "CLARIFICATION_REQUIRED", scope: "DINAR_INTERNAL", topic: "CONNECT", ...(options?.length ? { options } : {}) } } as ToolResult,
  };
}

export async function renderPick(outcome: PickOutcome, note: string): Promise<Turn> {
  switch (outcome.status) {
    case "UNAVAILABLE":
      return advice("هذا المنتج لم يعد متاحًا من المتجر. أعد البحث لترى العروض الحالية. لم أرسل شيئًا.", {});
    case "REFUSED":
      return advice(`${REFUSALS[outcome.refusal] ?? "رفض النظام هذا الطلب؛ لم أرسل شيئًا."} (${outcome.businessName})`, {});
    case "MANY_STORES":
      return advice("اخترت منتجات من أكثر من متجر؛ كل متجر طلب مستقل. اختر من متجر واحد في كل مرة. لم أرسل شيئًا.", {});
    case "ONE_PER_ORDER":
      return advice(`«${outcome.businessName}» يستقبل منتجًا واحدًا في كل طلب عبر جاسم. اختر كل منتج وحده، مثل «اختر رقم 1». لم أرسل شيئًا.`, {});
    case "STORE_CHECKOUT": {
      const universalCards = { version: 1 as const, cards: outcome.cards, note };
      const basket = await publicBasketFlag(universalCards);
      const where = outcome.businessName ? `«${outcome.businessName}» يستقبل الطلبات في موقعه.` : "هذا المتجر يبيع في موقعه.";
      return {
        tool: "connectPick",
        version: 1,
        result: {
          kind: "SURFACE",
          surface: "CONNECT_RESULTS",
          resultSetId: randomUUID(),
          universalCards,
          ...basket,
          prompt: `اخترت ${outcome.cards.map((card) => `«${card.title.slice(0, 60)}»`).join(" و")}. ${where} ${basket.publicBasket ? "اختر الكمية واضغط «ادفع في موقع المتجر»." : "افتحه من البطاقة لتكمل الشراء هناك."} الدفع لدى المتجر، لا لدى جاسم.`,
          query: { kind: "CONNECT", universalCards },
          listings: [],
        } as ToolResult,
      };
    }
    case "ASK":
      if (outcome.values)
        return advice(
          `اختر ${outcome.label} لـ«${outcome.title.slice(0, 80)}» من «${outcome.businessName}»: ${outcome.values.join("، ").slice(0, 300)}. اضغط أو اكتب ${outcome.label}. لم أرسل شيئًا بعد.`,
          state(outcome.state),
          [...outcome.values.slice(0, 5).map((value) => ({ label: value.slice(0, 60), message: `${outcome.label}: ${value}`.slice(0, 120) })), { label: "إلغاء", message: "إلغاء الطلب" }],
        );
      return advice(
        `لأرسل طلب «${outcome.title.slice(0, 80)}» إلى «${outcome.businessName}» أحتاج: ${outcome.label}. اكتبه في رسالتك التالية. لم أرسل شيئًا بعد.`,
        state(outcome.state),
        [{ label: "إلغاء", message: "إلغاء الطلب" }],
      );
    case "CONFIRM": {
      // P3 (DINAR_CONNECT_ORDER_SUMMARY): the summary card above the confirmation.
      const summary = outcome.summary ? orderSummarySurface({ businessName: outcome.businessName, ...outcome.summary }) : undefined;
      return {
        tool: "connectPick",
        version: 1,
        result: {
          kind: "SURFACE",
          surface: "CONNECT_RESULTS",
          resultSetId: randomUUID(),
          query: state(outcome.state),
          listings: [],
          prompt: `جهّزت طلب ${outcome.lines.map((line) => `«${line.title.slice(0, 60)}» × ${line.quantity}`).join(" و")} إلى «${outcome.businessName}». راجع ما سيُرسل في البطاقة، ولن يُرسل شيء قبل أن تؤكد. السعر والدفع والتنفيذ لدى المتجر.`,
          connectToolResult: { ...outcome.call, connector: outcome.businessName },
          ...(summary ? { displaySurface: summary } : {}),
        } as ToolResult,
      };
    }
  }
}

export async function executeConnectPickTurn(input: { actorId: string; market: ConnectMarket; conversationId: string; message: string }): Promise<Turn | null> {
  if (!connectEnabled() || !connectPickEnabled()) return null;
  const latest = await latestResultSet(input.conversationId, input.market.id);
  if (!latest || (latest.query.kind !== "CONNECT" && latest.query.kind !== "CONNECT_PICK")) return null;
  const pending = latest.query.kind === "CONNECT_PICK" && latest.query.step === "ASKING" ? (latest.query as unknown as PickState) : undefined;
  const pick = parsePick(input.message);
  if (pending && !pick) {
    if (isPickCancel(input.message)) return advice("ألغيت الطلب. لم أرسل شيئًا إلى المتجر.", { ...state(pending), step: "DONE", asking: undefined });
    const answered = await answerPick({ actorId: input.actorId, market: input.market, state: pending, message: input.message });
    if (answered === "NOT_AN_ANSWER") return null;
    return renderPick(answered, "");
  }
  if (!pick) return null;
  const source = await pickSource(input.conversationId, input.market.id, latest);
  if (!source) return null;
  const missing = pick.ordinals.find((ordinal) => !source.cards[ordinal - 1]);
  if (missing) return advice(`لا يوجد عرض رقم ${missing} في آخر نتائج المتاجر (عددها ${source.cards.length}).`, {});
  // P4 (DINAR_CONNECT_MULTI_ITEM): several cards of one store in one order.
  if (pick.ordinals.length > 1 && connectMultiItemEnabled()) {
    const outcome = await startMultiPick({ actorId: input.actorId, market: input.market, cards: pick.ordinals.map((ordinal) => source.cards[ordinal - 1]!), sourceResultSetId: source.resultSetId });
    return renderPick(outcome, "عروض اخترتها من نتائج المتاجر. الشراء والدفع لدى المتجر.");
  }
  const card = source.cards[pick.ordinal - 1]!;
  const outcome = await startPick({ actorId: input.actorId, market: input.market, card, quantity: pick.quantity, sourceResultSetId: source.resultSetId });
  return renderPick(outcome, "عرض اخترته من نتائج المتاجر. الشراء والدفع لدى المتجر.");
}
