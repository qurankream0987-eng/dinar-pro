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

/**
 * What the payment provider wrote in the address when it brought the person back to the chat. It is read once
 * and removed. It only says where to look: «paid» still comes from the server's own record.
 */
export const paymentReturn = (() => {
  if (typeof window === "undefined" || !window.location?.search) return {};
  const url = new URL(window.location.href);
  const { payment, setup, status, pay } = Object.fromEntries(url.searchParams) as Record<string, string | undefined>;
  const paid = payment?.startsWith("pay_"), saved = setup?.startsWith("sint_");
  if (!paid && !saved) return {};
  for (const name of ["payment", "setup", "status", "pay", "client_secret"]) url.searchParams.delete(name);
  try { window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`); } catch { /* the words stay in the address; harmless */ }
  return { payment: Boolean(paid && status !== "canceled" && status !== "failed"), checkout: pay, cardSaved: Boolean(saved && (!status || status === "succeeded")) };
})() as { payment?: boolean; checkout?: string; cardSaved?: boolean };
/** The chat's own address, with the checkout to look at first. */
export const returnAddress = (checkout: string) => `${window.location.origin}${window.location.pathname}?pay=${checkout}`;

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
