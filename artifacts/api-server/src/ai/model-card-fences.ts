/**
 * Smart card engine 1A-3: model text never becomes a commercial card.
 *
 * A ```jassim-card```, ```jassim-delivery-tracker``` or ```jassim-go-sell``` block in a model reply
 * would be drawn as a card showing prices, order states or campaign figures that no server record
 * backs. Such a block is NEUTRALIZED, not deleted: its opening line becomes «```text», so the content
 * stays readable as an ordinary code block (an educational example of the format survives) but can
 * never become a card. Real cards come only from the server (search results → smart store card, the
 * order's own tracking, the campaign builder).
 *
 * The reading is line by line and mirrors the web's parser (artifacts/dinar/src/features/ai/rich-text.ts)
 * exactly: a fence is a whole line «```lang»; the block runs to the next fence line, or to the end when
 * unclosed. Only the opening line of such a block changes; every other character of the reply is kept.
 *
 * ```jassim-connect-url``` stays: it carries no data from the model (it only opens the empty
 * "connect my store" input). The general ```dinar-*``` answer cards keep their own rules.
 */
const FENCE = /^(\s*)```\s*([\w+#.-]*)\s*$/u;
const isUntrusted = (language: string) => {
  const normalized = language.trim().toLowerCase();
  return normalized.startsWith("jassim-") && normalized !== "jassim-connect-url";
};

/** The reply with model-authored commercial card blocks turned into plain code blocks. */
export function withoutModelCardFences(reply: string): { text: string; neutralized: number } {
  if (!reply.includes("```")) return { text: reply, neutralized: 0 };
  const lines = reply.split("\n");
  let neutralized = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const fence = lines[index]!.match(FENCE);
    if (!fence) continue;
    // A block: its opening line, its body, and its closing line (if any).
    if (isUntrusted(fence[2] ?? "")) {
      lines[index] = `${fence[1] ?? ""}\`\`\`text`;
      neutralized += 1;
    }
    index += 1;
    while (index < lines.length && !FENCE.test(lines[index]!)) index += 1;
  }
  return neutralized ? { text: lines.join("\n"), neutralized } : { text: reply, neutralized: 0 };
}
