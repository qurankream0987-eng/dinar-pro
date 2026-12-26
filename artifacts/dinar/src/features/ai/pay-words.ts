import { createContext } from "react";

/**
 * «نعم» written while a card asks to pay a shown price with the saved card. The word is read here, by a fixed
 * list, and never by a model. It counts only when exactly one price is being asked about, and only as a whole message.
 */
const YES = /^(?:(?:نعم|اي|ايوه|ايوا|اه|تمام|موافق|موافقه|ماشي|اوكي|اوك|ok|yes)(?:\s+(?:يا\s+)?جاسم)?(?:\s+(?:ادفع(?:ها|لي)?|موافق))?|(?:يا\s+)?جاسم\s+ادفع(?:ها|لي)?|ادفع(?:ها|لي)?(?:\s+يا\s+جاسم)?)$/u;
export function isPayYes(message: string): boolean {
  return YES.test(message.toLowerCase().replace(/[\u064b-\u0652\u0640]/gu, "").replace(/[أإآ]/gu, "ا").replace(/ة/gu, "ه").replace(/[.!،,؟?\s]+/gu, " ").trim());
}

/** True inside the conversation's very last message: a «نعم» written after anything newer answers that, not an older price. */
export const LastMessageContext = createContext(false);

const asking = new Set<() => void>();
/** A card whose price is on the screen and waits for a yes. Returns how to stop asking. */
export function askToPay(pay: () => void): () => void {
  asking.add(pay);
  return () => { asking.delete(pay); };
}
/** True when the message was the yes to the one price on the screen; it is then not sent as a chat message. */
export function answerPayment(message: string): boolean {
  if (asking.size !== 1 || !isPayYes(message)) return false;
  [...asking][0]!();
  return true;
}
