/**
 * Smart card engine 1A-3: model text never becomes a commercial card.
 *
 * A ```jassim-card```, ```jassim-delivery-tracker``` or ```jassim-go-sell``` block in a model reply
 * would show prices, order states or campaign figures that no server record backs. Such blocks are
 * removed from the reply before it is stored or shown; real cards come only from the server (search
 * results → smart store card, the order's own tracking, the campaign builder).
 *
 * ```jassim-connect-url``` stays: it carries no data from the model (it only opens the empty
 * "connect my store" input). The general ```dinar-*``` answer cards keep their own rules.
 */
const UNTRUSTED = "jassim-(?!connect-url\\b)[a-z0-9-]+";
const CLOSED = new RegExp("```[ \\t]*" + UNTRUSTED + "[^\\n]*\\n[\\s\\S]*?```", "giu");
const UNCLOSED = new RegExp("```[ \\t]*" + UNTRUSTED + "[\\s\\S]*$", "iu");

export const MODEL_CARD_REMOVED_NOTE = "لا أعرض بطاقة لا تستند إلى بيانات جاسم الحقيقية.";

/** The reply without model-authored commercial cards, and whether one was removed. */
export function withoutModelCardFences(reply: string): { text: string; removed: number } {
  let removed = 0;
  let text = reply.replace(CLOSED, () => {
    removed += 1;
    return "";
  });
  // A truncated reply can end inside an opened block: drop it to the end, never show its JSON.
  if (UNCLOSED.test(text)) {
    removed += 1;
    text = text.replace(UNCLOSED, "");
  }
  if (!removed) return { text: reply, removed };
  text = text.replace(/\n{3,}/gu, "\n\n").trim();
  return { text: text || MODEL_CARD_REMOVED_NOTE, removed };
}
