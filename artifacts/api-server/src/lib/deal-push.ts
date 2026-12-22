/**
 * Deal thread PR-5 -> routed through the central notify() engine (PR N-2).
 * Push only (never email or SMS), only when both DINAR_DEAL_THREAD and DINAR_PUSH are on.
 * Payload is the generic Arabic template and a direct deal link; never message text, prices, or numbers.
 */
import { notify } from "./notify";
import { LEGACY_DEAL_EVENT_MAP } from "./notify-catalog";
import { getDefaultPushTransport, type PushTransport } from "./push";

export type DealPushTemplate = "DEAL_MESSAGE" | "DEAL_REMINDER" | "DEAL_AGREEMENT" | "DEAL_AGREED" | "DEAL_EXPIRING";

let testTransport: PushTransport | undefined;
/** Tests only: a recording transport instead of Firebase. */
export function setDealPushTransportForTests(transport: PushTransport | undefined) {
  testTransport = transport;
}

/** Never throws; maps legacy deal template outcomes to the existing PushOutcome shape. */
export async function sendDealPush(
  recipientId: string,
  templateKey: DealPushTemplate,
  inquiryId: string,
  listingTitle?: string,
) {
  if (process.env.DINAR_DEAL_THREAD !== "true") return { status: "DISABLED" as const };
  const event = LEGACY_DEAL_EVENT_MAP[templateKey];
  const transport = testTransport ?? (await getDefaultPushTransport());
  const [result] = await notify(event, [recipientId], { inquiryId, listingTitle }, { transport });
  if (!result) return { status: "FAILED" as const };
  switch (result.outcome) {
    case "sent":
      return { status: "SENT" as const, sent: result.sent, pruned: result.pruned };
    case "disabled":
      return { status: "DISABLED" as const };
    case "muted":
      return { status: "OPTED_OUT" as const };
    case "throttled":
    case "deduped":
      return { status: "RATE_LIMITED" as const };
    case "no_devices":
      return { status: "NO_DEVICES" as const };
    case "not_configured":
      return { status: "NOT_CONFIGURED" as const };
    default:
      return { status: "FAILED" as const };
  }
}

export type DealEventKey =
  | "deal.message_new"
  | "deal.buyer_interest"
  | "deal.offer_new"
  | "deal.offer_answered"
  | "deal.agreement_pending"
  | "deal.agreement_confirmed"
  | "deal.cliq_marked_sent"
  | "deal.cliq_confirmed"
  | "deal.reminder_no_reply"
  | "deal.closing_soon"
  | "deal.dispute_opened"
  | "deal.dispute_settled"
  | "deal.dispute_closing_soon"
  | "deal.dispute_closed";

/** Triggers any deal notification event through the central notify() engine. Never throws. */
export async function notifyDealEvent(
  event: DealEventKey,
  recipientIds: readonly string[],
  inquiryId: string,
  listingTitle?: string,
) {
  if (process.env.DINAR_DEAL_THREAD !== "true") return [];
  const transport = testTransport ?? (await getDefaultPushTransport());
  return notify(event, recipientIds, { inquiryId, listingTitle }, { transport });
}
