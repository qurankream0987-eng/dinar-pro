/**
 * «مدفوعات طلبات متجري»: a Jassim Connect business owner sees, in the chat, the orders from its own
 * system that wait for its word on cash on delivery or CliQ (DINAR_CONNECT_DEAL_PAYMENTS). Each card
 * is the same server-built payment card the buyer sees, for the business's side. Deterministic: no
 * model, no money moves.
 */
import { randomUUID } from "node:crypto";
import { connectDealPaymentsEnabled } from "../lib/deal-payments/flag";
import { connectSellerDeals } from "../lib/deal-payments/service";
import { normalizeSearch } from "./search-context";
import type { ToolResult } from "./tool-registry";
import type { marketFor } from "../lib/markets";

type Market = Awaited<ReturnType<typeof marketFor>>;
const INTENT = /^(?:جاسم\s+)?(?:اعرض\s+|وريني\s+)?(?:مدفوعات|دفعات)\s+(?:طلبات\s+)?(?:متجري|نشاطي)$/u;

export function connectDealPaymentsIntent(message: string) {
  return INTENT.test(normalizeSearch(message).replace(/[؟?!.،]+$/u, "").trim());
}

export async function executeConnectDealPaymentsTurn(input: { actorId?: string; market: Market; message: string }) {
  if (!connectDealPaymentsEnabled() || !connectDealPaymentsIntent(input.message)) return null;
  const surface = (prompt: string, extra: Record<string, unknown> = {}) => ({
    tool: "connectDealPayments",
    version: 1 as const,
    result: {
      kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), query: {}, listings: [], prompt,
      advice: { kind: "CLARIFICATION_REQUIRED", scope: "DINAR_INTERNAL", topic: "CONNECT", ...extra },
    } as ToolResult,
  });
  if (!input.actorId) return surface("سجّل الدخول بحساب نشاطك لترى مدفوعات طلبات متجرك.");
  const cards = await connectSellerDeals({ actorId: input.actorId, market: input.market });
  if (!cards.length) return surface("لا توجد طلبات من متجرك بانتظار تأكيدك للدفع الآن.");
  return surface(
    `${cards.length === 1 ? "طلب واحد" : `${cards.length} طلبات`} من متجرك بانتظار كلمتك على الدفع. تأكيد الاستلام منك وحدك؛ «دفعت» من المشتري إبلاغ فقط.`,
    { connectDeals: cards },
  );
}
