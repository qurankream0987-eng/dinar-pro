/**
 * DINAR_FAST_CALLS=true: a spoken turn is asked for in the way a call needs. The reply streams, so its first
 * sentence is spoken while the rest is written; a request that says nothing is given up early and asked
 * once more; and instructions about tables, code and ad copy, which nobody hears, are not sent.
 * What the model may do, and every check on what it says, stays the same.
 */
import type { ModelToolDefinition } from "./model-gateway";
import { isSpokenTurn } from "./conversation-guidance";

export const fastCallsEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_FAST_CALLS?.trim().toLowerCase() === "true";
export const fastCall = (env?: NodeJS.ProcessEnv) => isSpokenTurn() && fastCallsEnabled(env);
/** DINAR_WRITTEN_STREAMING=true: a written answer from the configured OpenAI-compatible endpoint shows while it is written. */
export const writtenStreaming = (env: NodeJS.ProcessEnv = process.env) => !isSpokenTurn() && env.DINAR_WRITTEN_STREAMING?.trim().toLowerCase() === "true";

/** An answer usually begins well within this; a request still silent then is asked again. */
export const FIRST_WORD_MS = 8_000;
/** In a written turn a second model stands ready, so it is asked sooner: the first usually begins within three seconds. */
export const WRITTEN_FIRST_WORD_MS = 4_000;
/**
 * DeepSeek V4.1 Flash, as primary (owner, 2026-12-30), began its answers in 1.7 to 4.2 s on Dec 29: cut at 4 s, a
 * normal start would be thrown away and paid for twice. It is given the spoken-turn wait instead.
 */
export const writtenFirstWordMs = (model: string) => (/deepseek/iu.test(model) ? FIRST_WORD_MS : WRITTEN_FIRST_WORD_MS);
/** Words outside the answer tool are thrown away at the end (NO_TOOL_CALL): given this long to turn into a call, no more. */
export const OUTSIDE_ANSWER_MS = 2_500;
/** The same for thoughts that never become an answer; some of them come before every answer of a thinking model. */
export const THOUGHTS_ONLY_MS = 8_000;
/** The caller hears that it did not work by then, instead of after the 25 seconds a written turn has. */
export const CALL_ANSWER_MS = 18_000;

/** Openings of the instructions left out of a call. Each must match exactly one line (fast-calls.test.ts). */
export const UNHEARD = [
  "When it truly helps a general answer, you may add at most two visual cards",
  "Shape every answer like a strong general assistant",
  "Choose the form of each answer with display.",
  "When SERVER_CONVERSATION_CONTEXT.sellerEmployee.status is ACTIVE",
  "For D5 marketing copy",
  "For D5 publication",
  "For DRAFT_INQUIRY_REPLY",
  "For inventory claims in DRAFT_INQUIRY_REPLY",
  "For general requests (explanations",
  "Format conversationalReply as plain Markdown",
  "For mathematics and estimates",
  "For programming, explain the concept",
  "Marketing help (ads",
  "Persuade honestly",
  "SELLER_LISTING.claimCheck is authoritative",
  "In suggested copy and customer replies",
  "You draft text for the seller to review",
  "For writing requests",
] as const;
const UNHEARD_FIELDS = new Set(["display", "illustration", "planCard", "sellerEmployeeAction", "sellerEmployeeReply"]);

/** Asked aloud for something to look at, or for written copy: such a turn keeps every instruction. */
const TO_BE_SEEN = /جدول|رسم|مخطط|بطاق|كرت|صور|كبر|صغر|قارن|مقارن|خطه|خطة|خطوات|مثال|نموذج|اكتب|صياغ|اعلان|تسويق|ترويج|دعاي|وصف|عنوان|زبون|زباين|عميل|سوق|صيغ|كود|برمج|table|chart|code|write/iu;
export const heardOnly = (message: string) => !TO_BE_SEEN.test(message.normalize("NFKC").replace(/[\u064b-\u0652\u0640]/gu, "").replace(/[أإآ]/gu, "ا"));

export const callInstructions = (prompt: string) => prompt.split("\n").filter((line) => !UNHEARD.some((opening) => line.startsWith(opening))).join("\n");

/** The same turn schema without the fields for the eye, and with the reply asked for first: it is what is waited for. */
export function callTool(tool: ModelToolDefinition): ModelToolDefinition {
  const { responseKind, conversationalReply, ...rest } = tool.parameters.properties as Record<string, unknown>;
  const others = Object.fromEntries(Object.entries(rest).filter(([name]) => !UNHEARD_FIELDS.has(name)));
  return { ...tool, parameters: { ...tool.parameters, properties: { responseKind, conversationalReply, ...others }, required: ["responseKind", "conversationalReply", "confidence"] } };
}
