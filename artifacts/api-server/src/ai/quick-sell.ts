/**
 * Quick sell (owner request 2026-12-24, DINAR_QUICK_SELL, off by default): «أريد أن أبيع» asks for a
 * photo at once; Jassim reads it and fills the seller's own draft card, and the account's area, number
 * and name are already on it. The seller changes anything by saying so, and only their publish
 * confirmation publishes. The price is never taken from the model.
 */
import OpenAI from "openai";
import { and, eq, inArray } from "drizzle-orm";
import { businessProfiles, db } from "@workspace/db";
import type { AiCallRecord } from "../lib/ai-spend";
import { logger } from "../lib/logger";
import { GroqListingPhotoSuggestionProvider, photoContent, strictSchema } from "./groq-listing-photo-provider";
import type { ListingPhotoSuggestionProvider } from "./listing-photo-intelligence";
import { resolveAIModelRuntimeConfiguration } from "./model-gateway";
import { visionEnv } from "./visual-search";

export const quickSellEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_QUICK_SELL === "true";

export const ASK_FOR_PHOTO = "أرسل صورة منتجك 📷 وأنا أجهّز بطاقة البيع بكل التفاصيل. إن لم تكن لديك صورة الآن فاكتب اسم المنتج.";
export const ASK_GUEST_FOR_PHOTO = "سجّل الدخول ثم أرسل صورة منتجك 📷 وأنا أجهّز بطاقة البيع بكل التفاصيل. أو اكتب اسم المنتج الآن ونبدأ به.";

const POINTING = /^(?:و?(?:هذا|هذه|هذي|هاي|هاد|هادا|هادي|هيدا|هيدي|هاذا|دا|ده|دي|هي|هو|هيه|هوه|هيها|هيو|تفضل|اتفضل|خذ|خد|شوف|شوفها|شوفه|يا|جاسم|تمام|طيب|اوك|اوكي|نعم|الصوره|صوره|صورته|صورتها|صورتو|الصور|صور|المنتج|منتجي|القطعه|بضاعتي|لل|ل|من|هنا|مرفقه|ارسلتها|ارسلته|بعتتها|لك|الك|اليك))+$/u;
/** Words sent with a photo that only point at it («هذه هي», «تفضل صورته»): they describe nothing. */
export function onlyPointsAtPhoto(message: string): boolean {
  const words = message.normalize("NFKC").replace(/[\u064B-\u0652ـ]/gu, "").replace(/[أإآ]/gu, "ا").replace(/ة/gu, "ه").replace(/ى/gu, "ي").replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/u).filter(Boolean);
  return words.length <= 8 && words.every((word) => POINTING.test(word));
}

const TOOL = "fillListingCard";

/** Reads listing photos with the deployment's own image-capable model (the slot visual search uses). */
class SlotListingPhotoSuggestionProvider extends GroqListingPhotoSuggestionProvider {
  protected override readonly providerLabel = this.configuration.provider;
  protected override readonly analysesPerHour = 20;
  protected override readonly arabicCard = true;
  readonly reportsCalls = true;

  protected override async complete(prompt: string, images: string[], onCall?: (call: AiCallRecord) => void): Promise<string> {
    const slot = this.configuration;
    const started = Date.now();
    const record = (outcome: "SUCCESS" | "FAILED", usage?: { prompt_tokens?: number; completion_tokens?: number }) => {
      onCall?.({ kind: "PRIMARY", outcome, provider: slot.provider, model: slot.requestedModel, imageUnits: images.length, inputTokens: usage?.prompt_tokens, outputTokens: usage?.completion_tokens });
      logger.info({ event: "jassim_listing_photo", outcome, images: images.length, latencyMs: Date.now() - started, inputTokens: usage?.prompt_tokens, outputTokens: usage?.completion_tokens }, "Listing photo read");
    };
    const routing = slot.openRouterRouting;
    const body = {
      model: slot.requestedModel,
      temperature: 0.1,
      max_tokens: 1200,
      messages: [
        { role: "system" as const, content: `${prompt}\nReply only by calling ${TOOL}.` },
        { role: "user" as const, content: photoContent(images) },
      ],
      tools: [{ type: "function" as const, function: { name: TOOL, description: "The candidate details of the listing in the photos.", parameters: strictSchema() as unknown as Record<string, unknown> } }],
      tool_choice: "required" as const,
      ...(routing
        ? { provider: { order: routing.order, allow_fallbacks: false, require_parameters: routing.requireParameters, ...(routing.dataCollection ? { data_collection: routing.dataCollection } : {}), ...(routing.zdr ? { zdr: true } : {}) } }
        : {}),
      ...(slot.thinking === "disabled" ? (routing ? { reasoning: { enabled: false } } : { chat_template_kwargs: { enable_thinking: false } }) : {}),
    };
    let response: OpenAI.Chat.Completions.ChatCompletion;
    try {
      response = await this.client.chat.completions.create(body as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming, { timeout: 25_000, maxRetries: 0 });
    } catch (error) {
      record("FAILED");
      throw error;
    }
    record("SUCCESS", response.usage);
    const message = response.choices[0]?.message;
    const call = message?.tool_calls?.find((item) => item.type === "function" && item.function.name === TOOL);
    const text = call?.type === "function" ? call.function.arguments : message?.content;
    if (!text) throw new Error("Vision provider returned no structured content.");
    return text.replace(/^\s*```(?:json)?\s*|\s*```\s*$/gu, "");
  }
}

/** Undefined unless quick sell is on and an image-capable model is configured. */
export function createSlotListingPhotoSuggestionProvider(env: NodeJS.ProcessEnv = process.env, client?: OpenAI): ListingPhotoSuggestionProvider | undefined {
  if (!quickSellEnabled(env) || env.BDINAR_BLOCK_MODEL_CALLS === "1") return undefined;
  try {
    const scoped = visionEnv(env);
    const runtime = resolveAIModelRuntimeConfiguration(scoped);
    const slot = runtime.primary;
    const apiKey = scoped[slot.credentialName];
    if (!runtime.capabilities.imageInput || slot.provider !== "OPENAI_COMPATIBLE" || !slot.baseURL || !apiKey) return undefined;
    return new SlotListingPhotoSuggestionProvider(client ?? new OpenAI({ apiKey, baseURL: slot.baseURL }), slot);
  } catch {
    return undefined;
  }
}

/** The account's one open business in this market; with several, the seller is not guessed for. */
export async function sellerBrand(ownerUserId: string, marketId: string): Promise<string | undefined> {
  const rows = await db
    .select({ name: businessProfiles.displayName })
    .from(businessProfiles)
    .where(and(eq(businessProfiles.ownerUserId, ownerUserId), eq(businessProfiles.marketId, marketId), inArray(businessProfiles.verificationStatus, ["DRAFT", "DOCUMENTS_REQUIRED", "PENDING_REVIEW", "VERIFIED"])))
    .limit(2);
  return rows.length === 1 ? rows[0]!.name : undefined;
}
