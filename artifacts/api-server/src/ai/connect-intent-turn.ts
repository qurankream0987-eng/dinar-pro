/**
 * Jassim Connect G2 in the one conversation: a request a connected business can serve is answered
 * with the businesses that offer it and what is still missing. Reads only: nothing is sent to any
 * business and no price is shown (G3 takes the request to an offer, a confirmation and a receipt).
 */
import { randomUUID } from "node:crypto";
import { connectEnabled } from "../connect/access-gate";
import { routeConnectIntent, type ConnectIntentKind } from "../connect/intent-router";
import { SLOT_LABELS, type ConnectSlot } from "../connect/capability-profile";
import type { ToolResult } from "./tool-registry";

type Turn = { tool: string; version: 1; result: ToolResult };

const KIND_NEED: Record<ConnectIntentKind, string> = {
  RIDE: "مشوار",
  DELIVERY: "توصيل",
  FOOD: "طلب طعام",
  BOOKING: "حجز موعد",
};
const VIA: Record<string, string> = { TOOL: "مربوط بنظامه", MANUAL_LINK: "عبر الربط اليدوي", WEBSITE: "من موقعه" };
const ASK: Record<string, string> = {
  ORIGIN: "من أين؟",
  DESTINATION: "إلى أين؟",
  TIME: "متى؟",
  PARTY_SIZE: "كم شخصًا؟",
  QUANTITY: "كم العدد؟",
  ITEM: "ماذا تطلب؟",
  LOCATION: "ما الموقع؟",
  CONTACT: "رقم للتواصل؟",
  DETAILS: "ما التفاصيل؟",
};

const advice = (prompt: string, options?: { label: string; message: string }[]): Turn => ({
  tool: "connectIntent",
  version: 1,
  result: { kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), query: {}, listings: [], prompt, advice: { kind: "CLARIFICATION_REQUIRED", scope: "DINAR_INTERNAL", topic: "CONNECT", ...(options?.length ? { options } : {}) } } as ToolResult,
});

export async function executeConnectIntentTurn(input: { marketId: string; message: string }): Promise<Turn | null> {
  if (!connectEnabled()) return null;
  const routing = await routeConnectIntent({ marketId: input.marketId, message: input.message });
  if (!routing) return null;
  const need = KIND_NEED[routing.intent.kind];
  if (routing.status === "NO_MATCH") {
    // «أبغى برجر» may be a product: the marketplace answers it.
    if (!routing.intent.serviceOnly) return null;
    return advice(`لا يوجد في سوقك الآن نشاط مربوط بجاسم كونكت يقدّم ${need}. لم أرسل طلبك لأي جهة، ولا أملك سعرًا له.`);
  }
  const said = Object.entries(routing.intent.slots).map(([slot, value]) => `${SLOT_LABELS[slot as ConnectSlot] ?? slot}: ${value}`);
  const lines = routing.matches.map((match, index) => {
    const missing = match.missing.length ? ` — ينقص: ${match.missing.map((item) => item.label).join("، ")}` : " — المعلومات كاملة";
    return `${index + 1}. ${match.businessName} (${match.kindLabel}، ${VIA[match.via] ?? ""})${missing}`;
  });
  const missingAll = [...new Set(routing.matches[0]!.missing.map((item) => item.slot))];
  const question = missingAll.length ? `\n${missingAll.map((slot) => ASK[slot]).join(" ")}` : "";
  return advice(
    `هذه نشاطات مربوطة في سوقك تقدّم ${need}:\n${lines.join("\n")}${said.length ? `\nفهمت من طلبك: ${said.join("، ")}.` : ""}${question}\nالسعر والتنفيذ لدى النشاط نفسه، ولن أرسل شيئًا لأي نشاط قبل تأكيدك.`,
  );
}
