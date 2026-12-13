/**
 * C2 step 3 — editing a seller draft from its card, through the chat's own draft code.
 *
 * Each typed edit is turned into the same explicit edit the seller could type in the chat
 * («العنوان: …», «الكمية 3», «الوصف: …», «رقم التواصل …», «السعر …», a photo) and run through
 * listingDraft with the previous draft in memory. Nothing here sets a draft field directly, so
 * every rule of the chat path (validation, consent, price precision, publication requirements)
 * applies unchanged. An edit the draft code did not apply is refused; nothing is saved then.
 */
import type { CardEditableField, CardFieldEdit } from "@workspace/api-zod/card-action";
import { listingDraft } from "./listing-draft";
import type { ToolResult } from "./tool-registry";

type Market = { id: string; currencyCode: string };
export type DraftEditOutcome =
  | { status: "APPLIED"; payload: Record<string, unknown>; prompt: string }
  | { status: "REJECTED"; reason: "INVALID_EDIT" | "EXPIRED"; message: string; fields?: CardEditableField[] };

/** The surface fields of a draft reply, exactly as the chat turn stores them. */
const DRAFT_PAYLOAD_KEYS = [
  "surface", "resourceIds", "resourceId", "hideMap", "draft", "draftStep", "draftReview", "cardPresentation",
  "sellerInsight", "preparedDraft", "photoSuggestionStatus", "photoSuggestions", "photoSuggestionUncertainties",
] as const;

function payloadOf(result: ToolResult): Record<string, unknown> {
  const out: Record<string, unknown> = { listings: [] };
  for (const key of DRAFT_PAYLOAD_KEYS) {
    const value = (result as Record<string, unknown>)[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** The chat's own wording for one typed edit; undefined when the card cannot carry it. */
function chatEdit(edit: CardFieldEdit, market: Market): { message: string; images?: string[] } | undefined {
  const value = edit.value.replace(/\s+/g, " ").trim();
  if (!value) return undefined;
  switch (edit.field) {
    case "TITLE": return value.length >= 3 && value.length <= 120 ? { message: `العنوان: ${value}` } : undefined;
    case "DESCRIPTION": return value.length >= 10 ? { message: `الوصف: ${value}` } : undefined;
    case "QUANTITY": return /^\d{1,7}$/.test(value) ? { message: `الكمية ${value}` } : undefined;
    case "PHONE": return /^\+?[\d\s-]{7,20}$/.test(value) ? { message: `رقم التواصل ${value}` } : undefined;
    case "PRICE": return /^\d{1,9}(?:\.\d{1,3})?$/.test(value) ? { message: `السعر ${value} ${market.currencyCode}` } : undefined;
    case "IMAGE": return /^\/objects\/listing-photos\/[A-Za-z0-9/_.-]{1,200}$/.test(value) ? { message: "هذه صورة المنتج", images: [value] } : undefined;
    // The currency is the market's; the category is chosen from the server's list in the chat.
    case "CURRENCY": return undefined;
    case "CATEGORY": return undefined;
  }
}

const sameDraft = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export async function applyDraftCardEdits(input: {
  conversationId: string;
  actorId: string;
  market: Market;
  previous: Record<string, unknown>;
  edits: readonly CardFieldEdit[];
  /** The photo-ownership check of the chat path (validateListingPhotoPathsForOwner). */
  verifyPhotos: (paths: readonly string[]) => Promise<void>;
}): Promise<DraftEditOutcome> {
  if (["published", "choose_draft"].includes(String(input.previous.draftStep ?? "")))
    return { status: "REJECTED", reason: "EXPIRED", message: "هذه المسودة لم تعد قيد التحرير." };
  let payload = input.previous;
  let prompt = "";
  for (const edit of input.edits) {
    if (edit.field === "CURRENCY" && edit.value.trim().toUpperCase() === input.market.currencyCode) continue;
    const chat = chatEdit(edit, input.market);
    if (!chat) {
      const message = edit.field === "CATEGORY" ? "اختر التصنيف من المحادثة؛ القائمة تأتي من السوق." : edit.field === "CURRENCY" ? `عملة هذا السوق ${input.market.currencyCode}.` : "القيمة غير صالحة لهذا الحقل.";
      return { status: "REJECTED", reason: "INVALID_EDIT", message, fields: [edit.field] };
    }
    if (chat.images) {
      try { await input.verifyPhotos(chat.images); }
      catch { return { status: "REJECTED", reason: "INVALID_EDIT", message: "الصورة غير متاحة لهذا الحساب؛ ارفعها من جديد.", fields: ["IMAGE"] }; }
    }
    const result = await listingDraft(input.conversationId, chat.message, "SELL", chat.images ?? [], undefined, input.actorId, { previous: payload });
    if (!result || result.surface !== "SELL")
      return { status: "REJECTED", reason: "INVALID_EDIT", message: "تعذّر تطبيق هذا التعديل على المسودة.", fields: [edit.field] };
    const next = payloadOf(result);
    if (sameDraft(next.draft, payload.draft))
      return { status: "REJECTED", reason: "INVALID_EDIT", message: result.prompt ?? "لم يتغيّر شيء في المسودة.", fields: [edit.field] };
    payload = next;
    prompt = result.prompt ?? prompt;
  }
  if (payload === input.previous) return { status: "REJECTED", reason: "INVALID_EDIT", message: "لا يوجد تعديل لتطبيقه." };
  return { status: "APPLIED", payload, prompt: prompt || "حدّثت المسودة." };
}
