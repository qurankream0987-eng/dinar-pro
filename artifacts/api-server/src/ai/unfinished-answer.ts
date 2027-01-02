import { extractReplyDraft } from "./reply-draft-stream";

/** What a streamed call has produced so far; the turn's deadline reads it. */
export type AnswerProgress = { firstChunkAt?: number; firstTextAt?: number; arguments?: string };

/**
 * DINAR_KEEP_WRITTEN_ANSWER (off by default): when the time of a turn ends while the model is still
 * writing, the part the user has already watched appear is kept up to its last whole sentence,
 * instead of being replaced by a failure.
 */
export const keepWrittenAnswer = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_KEEP_WRITTEN_ANSWER?.trim().toLowerCase() === "true";

const MIN_KEPT = 160;
const CONTINUE_NOTE = "انتهى وقت الإجابة قبل أن أكملها. قل «أكمل» لأتابع من هنا.";

/** Whole sentences only, and never half a card, table row or code block. */
export function wholeSentences(text: string): string {
  let kept = text;
  const fences = [...kept.matchAll(/^\s*(`{3,}|~{3,})/gmu)];
  if (fences.length % 2) kept = kept.slice(0, fences.at(-1)!.index);
  const end = Math.max(...[...kept.matchAll(/[.!؟?…](?=\s|$)|\n/gu)].map((match) => match.index + match[0].length), 0);
  return kept.slice(0, end).trim();
}

/**
 * The answer tool's arguments rebuilt from a cut stream, for the ordinary validation. Undefined when
 * too little was written, or when the turn had started to propose anything besides words.
 */
export function unfinishedAnswer(partialArguments: string | undefined, /** Stopped for its length: what is there is the answer, with nothing to continue. */ longEnough = false): string | undefined {
  const draft = partialArguments && extractReplyDraft(partialArguments);
  if (!draft) return undefined;
  // The words were all written and only the end of the call never came: that is a whole answer.
  const whole = /"conversationalReply"\s*:\s*"(?:[^"\\]|\\.)*"[\s,}]*$/u.test(partialArguments);
  const text = whole ? draft.trim() : wholeSentences(draft);
  if (text.length < MIN_KEPT) return undefined;
  let head: Record<string, unknown>;
  try {
    head = JSON.parse(`${partialArguments.slice(0, partialArguments.search(/"conversationalReply"\s*:/u))}"conversationalReply":""}`);
  } catch {
    return undefined;
  }
  if (["suggestedAction", "sellerEmployeeAction", "sellerEmployeeReply", "capability", "canonicalRequest", "plannedSteps"].some((field) => head[field] != null)) return undefined;
  const kind = head.responseKind === "GROUNDED_ADVICE" ? "GROUNDED_ADVICE" : head.responseKind === undefined || head.responseKind === "CONVERSATIONAL_RESPONSE" ? "CONVERSATIONAL_RESPONSE" : undefined;
  if (!kind) return undefined;
  return JSON.stringify({ responseKind: kind, confidence: 0.5, conversationalReply: whole || longEnough ? text : `${text}\n\n${CONTINUE_NOTE}` });
}
