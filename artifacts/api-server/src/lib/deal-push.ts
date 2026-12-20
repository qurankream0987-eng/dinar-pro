/**
 * Deal thread PR-5: push for deal conversations. Push only (never email or SMS), through the G-15
 * transport, and only when both DINAR_DEAL_THREAD and DINAR_PUSH are on. The payload is the generic
 * template text and a link to the deal inbox; never the message, a price, a name or a number.
 */
import { sendPushForNotification, type PushTransport } from "./push";

export type DealPushTemplate = "DEAL_MESSAGE" | "DEAL_REMINDER" | "DEAL_AGREEMENT" | "DEAL_AGREED" | "DEAL_EXPIRING";

let testTransport: PushTransport | undefined;
/** Tests only: a recording transport instead of Firebase. */
export function setDealPushTransportForTests(transport: PushTransport | undefined) {
  testTransport = transport;
}

/** Never throws; the outcome is logged by the push module. */
export async function sendDealPush(recipientId: string, templateKey: DealPushTemplate, inquiryId: string) {
  if (process.env.DINAR_DEAL_THREAD !== "true") return { status: "DISABLED" as const };
  return sendPushForNotification({ recipientId, templateKey, data: { inquiryId } }, testTransport ? { transport: testTransport } : {});
}
