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
