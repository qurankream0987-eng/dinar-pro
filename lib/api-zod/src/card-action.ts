/**
 * C2 step 1 — one event contract for every card that belongs to a conversation task.
 *
 * The chat and the card change the same task state (messages.metadata.taskSession). Each task
 * carries `updatedAtSeq`; a card shows the value it was built from (CardEnvelope.taskSeq) and
 * sends it back as `expectedTaskSeq`. The server applies an event only while that task has not
 * changed since; otherwise it refuses with STALE and returns the current card. A change in
 * another task of the same conversation never makes this card stale.
 *
 * The card sends ids and typed edits only — never free text that the server would have to
 * interpret, never a price or status it did not compute. The server re-checks ownership,
 * permissions and publication rules on every event; this contract only carries the request.
 */
import { z } from "zod";
import { CardEnvelopeSchema } from "./surface-composition";

export const CARD_ACTION_SCHEMA_VERSION = 1 as const;

const actionId = z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/);

/** Draft fields a card may edit in place. The same server code applies an edit from the chat. */
export const CARD_EDITABLE_FIELDS = ["TITLE", "DESCRIPTION", "PRICE", "CURRENCY", "IMAGE", "PHONE", "CATEGORY", "QUANTITY"] as const;
export type CardEditableField = (typeof CARD_EDITABLE_FIELDS)[number];

export const CardFieldEditSchema = z.object({
  field: z.enum(CARD_EDITABLE_FIELDS),
  /** The raw value typed or chosen in the card; the server validates and normalises it. */
  value: z.string().max(2000),
}).strict();
export type CardFieldEdit = z.infer<typeof CardFieldEditSchema>;

export const CardActionEventSchema = z.object({
  schemaVersion: z.literal(CARD_ACTION_SCHEMA_VERSION),
  conversationId: z.string().uuid(),
  /** CardEnvelope.surfaceId of the card the user acted on. */
  surfaceId: z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9:_-]+$/),
  taskId: z.string().trim().min(1).max(200),
  /** The task's updatedAtSeq the card was built from (CardEnvelope.taskSeq). */
  expectedTaskSeq: z.number().int().nonnegative(),
  /** One of the envelope's allowedActions; EDIT_FIELDS carries `edits`. */
  actionId,
  edits: z.array(CardFieldEditSchema).min(1).max(8).optional(),
  /** Retries of the same event are applied once. */
  idempotencyKey: z.string().uuid(),
}).strict().superRefine((event, ctx) => {
  if (event.actionId === "EDIT_FIELDS" && !event.edits)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["edits"], message: "EDIT_FIELDS needs edits" });
  if (event.actionId !== "EDIT_FIELDS" && event.edits)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["edits"], message: "edits belong to EDIT_FIELDS only" });
  if (event.edits && new Set(event.edits.map((edit) => edit.field)).size !== event.edits.length)
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["edits"], message: "a field is edited at most once per event" });
});
export type CardActionEvent = z.infer<typeof CardActionEventSchema>;

/** Why the server refused an event that was current. Text for the user comes with it. */
export const CARD_ACTION_REJECTIONS = [
  "NOT_FOUND", "FORBIDDEN", "ACTION_NOT_ALLOWED", "INVALID_EDIT", "PUBLICATION_REQUIREMENTS", "EXPIRED", "UNAVAILABLE",
] as const;

export const CardActionResultSchema = z.discriminatedUnion("status", [
  /** Applied: the task advanced; chat and card now show this envelope. */
  z.object({ status: z.literal("APPLIED"), taskSeq: z.number().int().nonnegative(), envelope: CardEnvelopeSchema, message: z.string().max(500).optional() }).strict(),
  /** The task changed since the card was built: nothing applied, here is the current card. */
  z.object({ status: z.literal("STALE"), taskSeq: z.number().int().nonnegative(), envelope: CardEnvelopeSchema, message: z.string().max(500) }).strict(),
  /** Current but refused (permission, rule, invalid value): nothing applied. */
  z.object({ status: z.literal("REJECTED"), reason: z.enum(CARD_ACTION_REJECTIONS), message: z.string().max(500), fields: z.array(z.enum(CARD_EDITABLE_FIELDS)).optional() }).strict(),
]);
export type CardActionResult = z.infer<typeof CardActionResultSchema>;

/** Parses an incoming event; an unknown version or shape is refused, never guessed. */
export function parseCardActionEvent(value: unknown): CardActionEvent | null {
  const parsed = CardActionEventSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
