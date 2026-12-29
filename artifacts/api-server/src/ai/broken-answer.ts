/**
 * A model can fall into a loop and write the same few characters until its limit (seen on 2026-12-24:
 * thousands of backticks around a one-line answer, with a stray English note between them). The stream
 * is stopped as soon as the loop shows, and whatever still gets through is mended before it is shown,
 * saved or sent back to a model.
 */
const TICKS = 12;
const SPAN = 160;
const UNIT = 16;

/** Whether the text ends in the same 1 to 16 characters, over and over. Real tables, lines and code stay far below this. */
export function endsInLoop(text: string): boolean {
  if (text.endsWith("`".repeat(TICKS))) return true;
  if (text.length < SPAN) return false;
  const tail = text.slice(-SPAN);
  for (let unit = 1; unit <= UNIT; unit += 1) {
    let same = unit;
    while (same < SPAN && tail[same] === tail[same - unit]) same += 1;
    if (same === SPAN) return true;
  }
  return false;
}

/**
 * The text without the loop it ends in: the same 1 to 16 characters written over and over are cut back to
 * where they began, so the words written before the loop can still be kept.
 */
export function withoutLoopTail(text: string): string {
  if (!endsInLoop(text)) return text;
  let best = text.length;
  for (let unit = 1; unit <= UNIT; unit += 1) {
    let start = text.length;
    while (start - unit > 0 && text[start - 1] === text[start - 1 - unit]) start -= 1;
    // The run is the repeated part beyond its first copy.
    if (text.length - start >= SPAN - unit) best = Math.min(best, start - unit);
  }
  return text.slice(0, Math.max(0, best));
}

/** The start of a run is not shown while it is still unclear whether it is a loop. */
export const withoutOpenRun = (draft: string) => draft.replace(/`{4,}[`\s]*$/u, "");

// Seven marks or more, whatever space lies between them: two real fences side by side have six.
const TICK_RUN = /(?:`\s*){7,}/gu;
// Ruled lines and table borders are not loops.
const OTHER_RUN = /([^\s`|\-=_*.~#─━═+][^\n`]{0,15}?)\1{39,}/gu;
const ARABIC = /[\u0600-\u06FF]/u;

/** The reply without loops. Around a loop, pieces in no Arabic of an Arabic reply are the model's own notes. */
export function mendedReply(reply: string): { text: string; mended: boolean } {
  const pieces = reply.replace(OTHER_RUN, "```````").split(TICK_RUN);
  if (pieces.length === 1) return { text: reply, mended: false };
  const spoken = pieces.map((piece) => piece.trim()).filter((piece) => /[\p{L}\p{N}]/u.test(piece));
  const arabic = spoken.some((piece) => ARABIC.test(piece));
  return { text: spoken.filter((piece) => !arabic || ARABIC.test(piece)).join("\n\n"), mended: true };
}

const HAN = /[\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/u;
const HAN_RUN = /[^\S\n]*[(（]?[\u3000-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]+(?:[\s\dA-Za-z.,:/%+-]*[\u3000-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]+)*[)）]?/gu;

/** East Asian text that slipped into an Arabic answer nobody asked for in that language is the model's own noise. */
export function withoutStrayScript(reply: string, message: string): string {
  if (!HAN.test(reply) || !ARABIC.test(reply) || HAN.test(message) || /صين|يابان|كوري|chinese|japanese|korean/iu.test(message) || reply.includes("```")) return reply;
  return reply.replace(HAN_RUN, "").replace(/[^\S\n]+\n/gu, "\n").replace(/\n{3,}/gu, "\n\n").trim();
}

/** «1. … 2. … 3. …» on one line reads as a list only when each item has its own line. */
export function withListLines(reply: string): string {
  if (reply.includes("```")) return reply;
  return reply.split("\n").map((line) => {
    if (line.includes("|")) return line;
    const marks = [...line.matchAll(/(?:^|\s)(\d{1,2})[.)]\s+(?=[\p{L}*«])/gu)];
    if (marks.length < 3 || marks.some((mark, index) => Number(mark[1]) !== index + 1)) return line;
    return line.replace(/\s+(?=(?:[1-9]|1\d)[.)]\s+[\p{L}*«])/gu, "\n");
  }).join("\n");
}

const STRAY_TAG = /[^\S\n]*<\/(body|html|p|div|br|a|span)\s*>[^\S\n]*/giu;

/**
 * A model sometimes ends its lines with a page's closing tag («…الأساسية. </body>للأداء…»). One that
 * nothing opened becomes the line break it stood for; HTML in code, or opened in the text, is left alone.
 */
export function withoutStrayTags(reply: string): string {
  if (!reply.includes("</") && !/<\/?[a-z]*$/iu.test(reply)) return reply;
  if (reply.includes("`")) return reply;
  return reply
    .replace(STRAY_TAG, (whole, tag: string) => new RegExp(`<${tag}[\\s>]`, "iu").test(reply) ? whole : /^(?:a|span)$/iu.test(tag) ? " " : "\n")
    .replace(/<\/[a-z]*$/iu, "")
    .replace(/\n{3,}/gu, "\n\n")
    .trimEnd();
}
