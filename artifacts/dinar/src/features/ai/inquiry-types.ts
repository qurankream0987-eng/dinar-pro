import { z } from "zod";

/** DINAR NEXT G2 inquiry payload contract, as the server rebuilt it. */
const text = z.string().max(1200);
const time = z.string().max(40).nullable();
const Message = z.object({
  id: z.string().max(80),
  authorRole: z.enum(["BUYER", "SELLER"]),
  authorLabel: text,
  mine: z.boolean(),
  provenance: z.enum(["BUYER_AUTHORED", "SELLER_AUTHORED", "DINAR_DRAFT_APPROVED"]),
  provenanceLabel: text,
  body: text,
  createdAt: z.string().max(40),
  submittedAt: time,
  deliveredAt: time,
  readAt: time,
  /** Deal thread PR-3: a checked photo, served to the two parties only. */
  photoUrl: z.string().regex(/^\/api\/inquiries\/[0-9a-f-]{36}\/messages\/inq-[0-9a-f-]{36}\/photo$/i).optional(),
  dealKind: z.enum(["AGREEMENT", "AGREEMENT_CONFIRMED"]).optional(),
});
const Fact = z.object({ kind: z.literal("INVENTORY"), source: z.literal("DINAR_RECORD"), text }).optional();
const Suggestion = z.object({ text: z.string().max(200), kind: z.string().max(20).optional(), topic: z.string().max(20).optional() });
/** Deal thread PR-4: the agreement card, every figure from the server. */
const Agreement = z.object({
  messageId: z.string().max(80),
  status: z.enum(["PROPOSED", "CONFIRMED", "CLOSED"]),
  statusLabel: text,
  proposerLabel: text,
  quantityLabel: text,
  unitLabel: text,
  totalLabel: text,
  handoverLabel: text,
  paymentLabel: text,
  priceSourceLabel: text,
  note: text,
  canConfirm: z.boolean(),
});
/** Deal thread (DINAR_DEAL_THREAD): the temporary deal conversation's server-built state. */
const Deal = z.object({
  open: z.boolean(),
  expiresAt: time,
  daysLeft: z.number().int().min(0).max(60).nullable(),
  expiryLabel: text.nullable(),
  closedReason: z.enum(["IDLE_EXPIRED", "LISTING_ENDED", "PARTY_CLOSED", "PARTY_BLOCKED", "AGREED"]).nullable(),
  closedLabel: text.nullable(),
  offer: z.object({ status: z.string().max(20), statusLabel: text, amountLabel: text }).nullable(),
  summary: z.array(text).max(8),
  suggestions: z.array(Suggestion).max(6),
  privacyNote: text,
  agreement: Agreement.nullable().optional(),
  commands: z.array(Suggestion).max(4).optional(),
  photo: z.object({ canSend: z.boolean(), hint: text.nullable() }).optional(),
}).optional();
const schema = z.object({
  view: z.enum(["DRAFT", "STATUS", "INCOMING", "LIST", "NOTICE"]),
  notice: text.optional(),
  failure: z.string().max(40).optional(),
  fact: Fact,
  // DRAFT
  body: text.optional(),
  provenanceLabel: text.optional(),
  lines: z.array(text).max(8).optional(),
  status: z.string().max(40).optional(),
  // STATUS / INCOMING
  counterpartLabel: text.optional(),
  statusLabel: text.optional(),
  awaitingMe: z.boolean().optional(),
  listing: z.object({ title: text, availableLabel: text.nullable() }).optional(),
  messages: z.array(Message).max(60).optional(),
  notification: z.object({
    status: z.enum(["NOT_CONFIGURED", "QUEUED", "SENT", "CANCELLED", "FAILED"]),
    label: text,
  }).optional(),
  privacyNote: text.optional(),
  deal: Deal,
  // NOTICE: a next step Jassim offers (e.g. send the typed price as an offer)
  suggestions: z.array(Suggestion).max(4).optional(),
  // LIST
  items: z.array(z.object({
    inquiryId: z.string().max(80), listingTitle: text, counterpartLabel: text, statusLabel: text, awaitingMe: z.boolean(),
    lastMessage: z.object({ authorLabel: text, body: text }).nullable(),
    deal: z.object({ daysLeft: z.number().int().min(0).max(60).nullable(), open: z.boolean(), agreementLabel: text.nullable(), closedLabel: text.nullable() }).optional(),
  })).max(20).optional(),
  /** Deal inbox (PR-5): the seller's own response time; shown to them only. */
  responseTime: text.optional(),
});
export type InquiryPayload = z.infer<typeof schema>;
export function normalizeInquiry(value: unknown): InquiryPayload | null {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
