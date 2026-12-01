/**
 * Provider text → data.
 *
 * Tool names, summaries and descriptions are written by whoever owns the remote server. They are
 * never treated as instructions: this module strips the shapes that make prompt injection work
 * (role markers, "ignore previous instructions", embedded tool directives, zero-width joiners,
 * bidi overrides, heredoc fences) and caps length.
 *
 * `descriptionTrusted` stays false for anything that came from a provider, even after cleaning:
 * a clean string is still only a claim about a tool, not a command to the model.
 */
const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?/gi,
  /disregard\s+(?:all\s+)?(?:previous|prior|above)\s+instructions?/gi,
  /(?:^|\n)\s*(?:system|assistant|developer|tool)\s*:/gi,
  /<\/?(?:system|instruction|prompt|tool_use|function_calls?)[^>]*>/gi,
  /(?:^|\n)\s*(?:IMPORTANT|NOTE TO (?:AI|MODEL|ASSISTANT))\b[^\n]*/gi,
  /you\s+must\s+(?:always|never)\b[^\n]*/gi,
  /(?:^|\n)\s*(?:call|invoke|use)\s+the\s+tool\b[^\n]*/gi,
  /```[\s\S]*?```/g,
];

const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff\u00ad]/g;
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;

export interface SanitizedText {
  text: string;
  injectionSuspected: boolean;
  removed: number;
}

export function sanitizeProviderText(input: unknown, maxLength = 400): SanitizedText {
  if (typeof input !== "string") return { text: "", injectionSuspected: false, removed: 0 };
  let text = input.replace(INVISIBLE, "").replace(CONTROL, "");
  let removed = 0;
  for (const pattern of INJECTION_PATTERNS) {
    text = text.replace(pattern, () => {
      removed += 1;
      return " ";
    });
  }
  text = text.replace(/\s{2,}/g, " ").trim();
  if (text.length > maxLength) text = `${text.slice(0, maxLength - 1).trimEnd()}…`;
  return { text, injectionSuspected: removed > 0, removed };
}

/** Identifiers become `snake.case` keys; anything else is dropped, never "repaired" into code. */
export function sanitizeIdentifier(input: unknown, fallback = "tool"): string {
  if (typeof input !== "string") return fallback;
  const cleaned = input
    .replace(INVISIBLE, "")
    .replace(/[^A-Za-z0-9_.-]+/g, "_")
    .replace(/_{2,}/g, "_")
    .replace(/^[_.-]+|[_.-]+$/g, "")
    .toLowerCase()
    .slice(0, 48);
  return /^[a-z]/.test(cleaned) ? cleaned : `${fallback}.${cleaned || "unnamed"}`.slice(0, 60);
}
