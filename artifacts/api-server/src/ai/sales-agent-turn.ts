/**
 * «البائع والمسوّق»: opens the seller's «روح بِع لي» card (DINAR_SALES_AGENT). The card reads the
 * seller's own products and limits live; the turn itself changes nothing and calls no model.
 */
import { randomUUID } from "node:crypto";
import { normalizeSearch } from "./search-context";
import { salesAgentEnabled } from "../lib/sales-agent";
import type { ToolResult } from "./tool-registry";

type Turn = { tool: string; version: 1; result: ToolResult };
/** The buttons on the other «روح بِع لي» cards send exactly this. */
export const SALES_AGENT_OPEN = "البائع والمسوّق";
const LEAD = "(?:جاسم\\s+)?(?:(?:افتح|اعرض|ورني|وريني|عدل|غير|حدد|اضبط|اريد|بدي|ابي|ابغي|ابغى)\\s+(?:لي\\s+)?)?";
const OPEN = new RegExp(`^${LEAD}(?:(?:ال)?بائع\\s+و\\s*(?:ال)?مسوق|(?:ال)?مسوق\\s+و\\s*(?:ال)?بائع|(?:تقرير|لوح[هة]|بطاق[هة])\\s+(?:(?:ال)?مسوق|(?:ال)?بائع|روح\\s+بيع\\s+لي)|حدود\\s+(?:(?:ال)?بائع|(?:ال)?بيع|(?:ال)?تفاوض)|(?:اقل|ادني|ادنى)\\s+سعر\\s+(?:اقبله|اقبل\\s+به)|مساعد\\s+(?:ال)?بيع|(?:اشتر(?:ي|ك)?\\s+(?:في\\s+)?)?باق[هة]\\s+(?:ال)?متجر(?:\\s+كامل[اهة]?)?|روح\\s+بي?ع\\s+لي\\s+(?:(?:لكل|لجميع|كل|جميع)\\s+منتجاتي|لمتجري(?:\\s+كامل[اهة]?)?))$`, "u");
const PROGRESS = /^(?:جاسم\s+)?(?:(?:وش|شو|ايش|ماذا)\s+(?:صار|بعت|فعلت|سويت|عملت)|كيف\s+(?:ال)?بيع|كم\s+بعت)\s+(?:(?:مع|في|ب)\s+)?(?:لي|روح\s+بيع\s+لي|منتجاتي|منتجي|اعلاناتي)$/u;

export function salesAgentIntent(message: string): boolean {
  const text = normalizeSearch(message).replace(/[ً-ْـ]/gu, "").replace(/[؟?!.،,«»]/gu, " ").replace(/\s+/gu, " ").trim();
  return OPEN.test(text) || PROGRESS.test(text);
}

export function executeSalesAgentTurn(input: { actorId?: string; message: string }): Turn | null {
  if (!salesAgentEnabled() || !salesAgentIntent(input.message)) return null;
  return {
    tool: "salesAgent",
    version: 1,
    result: {
      kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), query: {}, listings: [],
      prompt: input.actorId
        ? "هنا تضع حدودك لكل منتج، وأنا أبيع ضمنها: أجيب المشترين، وأفاوضهم حتى أقل سعر تقبله، وأعرض منتجك على من بحث عن مثله."
        : "سجّل الدخول أولًا لتضع حدود البيع لمنتجاتك.",
      advice: { kind: "GROUNDED_ADVICE", scope: "DINAR_INTERNAL", topic: "SALES_AGENT", ...(input.actorId ? { salesAgent: true } : {}) },
    } as ToolResult,
  };
}
