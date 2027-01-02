/**
 * Buying with one review and one button (owner request 2026-12-28, DINAR_QUICK_BUY, off by default).
 * The order card opens filled from the account; a number said in the chat («حبتين», «خليهم 3») is on it.
 * Nothing said here places an order: only the card's own button does, with the server's price.
 */
import { and, desc, eq } from "drizzle-orm";
import { aiResultSets, aiUiBlocks, conversations, db, messages } from "@workspace/db";
import { wordNumber } from "./canonical-offer";
import { normalizeSearch } from "./search-context";

export const quickBuyEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_QUICK_BUY === "true";

export const orderWords = (message: string) => normalizeSearch(message).replace(/[؟?!.،,]/gu, " ").replace(/\s+/g, " ").trim();
const UNIT = "(?:حبه|حبات|حبوب|قطعه|قطع|وحده|وحدات)";
const valid = (value: number | undefined) => (value !== undefined && Number.isInteger(value) && value >= 1 && value <= 1000 ? value : undefined);

/** «قطعتين», «3 حبات», «ثلاث قطع»: how many, only when a unit says so («العرض 2» is not a number of pieces). */
export function quantitySaid(message: string): number | undefined {
  const words = orderWords(message);
  if (/(?:^|\s)(?:حبتين|قطعتين|وحدتين)(?:\s|$)/u.test(words)) return 2;
  const said = new RegExp(`(?:^|\\s)(\\S+) ${UNIT}(?:\\s|$)`, "u").exec(words);
  return said ? valid(wordNumber(said[1]!)) : undefined;
}

/** «اشتري حبتين من الأول» is «اشتري الأول»: the number of pieces must not be read as the number of the offer. */
export const withoutQuantity = (message: string) =>
  orderWords(message)
    .replace(new RegExp(`(?:^|\\s)(?:حبتين|قطعتين|وحدتين|\\S+ ${UNIT})(?: من)?(?=\\s|$)`, "u"), " ")
    .replace(/\s+/g, " ")
    .trim();

/** The reply to «نعم»: the card above it is still the open one. */
export const PRESS_TO_SEND = "بقيت ضغطة واحدة: اضغط «أرسل الطلب إلى البائع» في بطاقة الطلب أعلاه. لا أرسله من الكلام حتى لا يُرسل بالخطأ.";

export type CardAnswer = { kind: "YES" } | { kind: "NO" } | { kind: "QUANTITY"; quantity: number };
/** A short answer to the order card that is the conversation's last reply. */
export function cardAnswer(message: string): CardAnswer | undefined {
  const words = orderWords(message);
  if (/^(?:نعم|اي|ايوه|اه|اكيد|تمام|موافق|اوكي|اوك|ماشي|يلا|(?:نعم )?(?:اكد|اكده|اكدها|ارسل|ارسله|ابعث|ابعته)(?: (?:ال)?طلب)?|تاكيد)$/u.test(words)) return { kind: "YES" };
  if (/^(?:لا|لا شكرا|الغ|الغي|الغاء|كنسل|بطلت|خلص بطلت)(?: (?:ال)?طلب)?$/u.test(words)) return { kind: "NO" };
  const bare = /^(?:(?:خليهم|خليها|خليه|خلي|بدي|اريد|ابي|ابغي|عاوز|اجعلها|اجعل) )?(?:(?:ال)?كميه )?(\S+)$/u.exec(words);
  const quantity = quantitySaid(message) ?? (bare ? valid(wordNumber(bare[1]!)) : undefined);
  return quantity && words.split(" ").length <= 5 ? { kind: "QUANTITY", quantity } : undefined;
}

/** The listing of the order card when it is the last reply, or the one before a short «press the button» reply. */
export async function openOrderCard(conversationId: string): Promise<string | undefined> {
  const last = await db.select({ payload: aiUiBlocks.payload, said: messages.body }).from(aiUiBlocks).leftJoin(messages, eq(messages.id, aiUiBlocks.messageId)).where(eq(aiUiBlocks.conversationId, conversationId)).orderBy(desc(aiUiBlocks.createdAt)).limit(2);
  const payload = (last[0]?.said === PRESS_TO_SEND ? last[1] : last[0])?.payload as { surface?: string; resultSetId?: string } | undefined;
  if (payload?.surface !== "CHECKOUT" || !payload.resultSetId) return undefined;
  // What the card stands for is read from the server's own row, not from the shown block.
  const [set] = await db.select({ query: aiResultSets.query }).from(aiResultSets).where(and(eq(aiResultSets.id, payload.resultSetId), eq(aiResultSets.conversationId, conversationId)));
  const query = set?.query as { kind?: string; listingId?: string } | undefined;
  return query?.kind === "DIRECT_ORDER" ? query.listingId : undefined;
}

/** The number of pieces said for this card, read back by its own buyer only. */
export async function cardQuantity(ref: string, listingId: string, actorId: string): Promise<number | undefined> {
  const [row] = await db
    .select({ query: aiResultSets.query })
    .from(aiResultSets)
    .innerJoin(conversations, eq(conversations.id, aiResultSets.conversationId))
    .where(and(eq(aiResultSets.id, ref), eq(conversations.ownerUserId, actorId)));
  const query = row?.query as { kind?: string; listingId?: string; quantity?: number } | undefined;
  return query?.kind === "DIRECT_ORDER" && query.listingId === listingId ? valid(query.quantity) : undefined;
}
