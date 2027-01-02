/**
 * Store card turn (DINAR_CONNECT_STORE_CARD): «اشترِ من الموقع رقم N» (the button on a Connect result) or
 * «اعرض متجر الثاني» shows that result's store as one card. Fixed code only; no model call.
 */
import { randomUUID } from "node:crypto";
import { connectEnabled } from "../connect/access-gate";
import type { ConnectMarket } from "../connect/partners";
import { connectStoreCardEnabled, latestConnectResults, parseStoreRequest, storeCardSurface, storeViewFor } from "../connect/store-card";
import type { ToolResult } from "./tool-registry";

type Turn = { tool: string; version: number; result: ToolResult };

function advice(prompt: string): Turn {
  return {
    tool: "connectStoreCard",
    version: 1,
    result: { kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), query: {}, listings: [], prompt, advice: { kind: "CLARIFICATION_REQUIRED", scope: "DINAR_INTERNAL", topic: "CONNECT" } } as ToolResult,
  };
}

export async function executeConnectStoreTurn(input: { market: ConnectMarket; conversationId: string; message: string }): Promise<Turn | null> {
  if (!connectEnabled() || !connectStoreCardEnabled()) return null;
  const position = parseStoreRequest(input.message);
  if (!position) return null;
  const source = await latestConnectResults(input.conversationId, input.market.id);
  if (!source) return null;
  const card = source.cards[position - 1];
  if (!card) return advice(`لا يوجد عرض رقم ${position} في آخر نتائج المتاجر (عددها ${source.cards.length}).`);
  const store = await storeViewFor(input.market, card);
  if (!store) return advice("هذا المتجر لم يعد معروضًا في جاسم الآن. أعد البحث لترى المتاجر الحالية. لم أفتح شيئًا.");
  // The chosen product first, then the store's other products as it lists them.
  const chosen = store.cards.find((entry) => entry.id === card.id || (entry.title === card.title && entry.providerId === card.providerId));
  const cards = (chosen ? [chosen, ...store.cards.filter((entry) => entry !== chosen)] : store.cards).slice(0, 6);
  const resultSetId = randomUUID();
  const universalCards = { version: 1 as const, cards, note: "منتجات من المتجر نفسه. الشراء والدفع في موقعه." };
  const displaySurface = storeCardSurface({ ...store, cards, chosenId: chosen?.id ?? "", resultSetId });
  return {
    tool: "connectStoreCard",
    version: 1,
    result: {
      kind: "SURFACE",
      surface: "CONNECT_RESULTS",
      resultSetId,
      universalCards,
      connectStoreView: true,
      displaySurface,
      prompt: `هذا متجر «${store.name}» (${store.hostname}). ${chosen ? `«${chosen.title.slice(0, 60)}» في أول البطاقة؛ ` : ""}اضغط «افتح صفحة الشراء في الموقع» لتكمل الشراء في صفحته الرسمية. الطلب والدفع هناك، وجاسم لا يتم الشراء عنك.`,
      query: { kind: "CONNECT", universalCards },
      listings: [],
    } as ToolResult,
  };
}
