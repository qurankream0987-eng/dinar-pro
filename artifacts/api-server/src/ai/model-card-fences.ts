/**
 * Smart card engine 1A-3: model text never becomes a commercial card.
 *
 * A ```jassim-card```, ```jassim-delivery-tracker``` or ```jassim-go-sell``` block in a model reply
 * would show prices, order states or campaign figures that no server record backs. Such blocks are
 * removed from the reply before it is stored or shown; real cards come only from the server (search
 * results → smart store card, the order's own tracking, the campaign builder).
 *
 * The reading is line by line and mirrors the web's parser (artifacts/dinar/src/features/ai/rich-text.ts)
 * exactly: a fence is a whole line «```lang»; the block runs to the next fence line, or to the end when
 * unclosed. So exactly what the browser would draw as a card is removed — nothing else: a fence inside
 * another code block, an inline «```jassim-card {…}```» on one line (the browser shows that as text,
 * not as a card) and the text after a block are kept.
 *
 * ```jassim-connect-url``` stays: it carries no data from the model (it only opens the empty
 * "connect my store" input). The general ```dinar-*``` answer cards keep their own rules.
 */
const FENCE = /^\s*```\s*([\w+#.-]*)\s*$/u;
const isUntrusted = (language: string) => {
  const normalized = language.trim().toLowerCase();
  return normalized.startsWith("jassim-") && normalized !== "jassim-connect-url";
};

export const MODEL_CARD_REMOVED_NOTE = "لا أعرض بطاقة لا تستند إلى بيانات جاسم الحقيقية.";

/** The reply without model-authored commercial cards, and how many were removed. */
export function withoutModelCardFences(reply: string): { text: string; removed: number } {
  if (!reply.includes("```")) return { text: reply, removed: 0 };
  const lines = reply.split("\n");
  const kept: string[] = [];
  let removed = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const fence = lines[index]!.match(FENCE);
    if (!fence) {
      kept.push(lines[index]!);
      continue;
    }
    // A block: its opening line, its body, and its closing line (if any) — kept or dropped whole.
    const start = index;
    index += 1;
    while (index < lines.length && !FENCE.test(lines[index]!)) index += 1;
    const end = Math.min(index, lines.length - 1);
    if (isUntrusted(fence[1] ?? "")) removed += 1;
    else kept.push(...lines.slice(start, end + 1));
  }
  if (!removed) return { text: reply, removed };
  const text = kept.join("\n").replace(/\n{3,}/gu, "\n\n").trim();
  return { text: text || MODEL_CARD_REMOVED_NOTE, removed };
}
