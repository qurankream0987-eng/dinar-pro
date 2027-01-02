/**
 * A Jassim Bird draft arrives ready (with DINAR_BIRD_ON_REQUEST): a question from the listing's own
 * facts, a prize and a number of winners. No model, no cost, and only a draft: the seller sees each
 * suggestion, changes what they like, and nothing is paid or shown before they approve the price.
 */
import { and, eq } from "drizzle-orm";
import { db, offers } from "@workspace/db";
import { BirdError, draftMissing, loadOwnBirdCampaign, normalizeBirdAnswer, updateBirdCampaign, type BirdDraftPatch } from "./jassim-bird";

/** Owner decision 2026-12-28: it costs the seller nothing until a sale. */
export const SUGGESTED_REWARD = { kind: "COUPON", label: "خصم 10%" } as const;
export const SUGGESTED_WINNERS = 5;

const NOT_A_NAME = /^(?:ال)?(?:للبيع|بيع|ابيع|جديد[هة]?|مستعمل[هة]?|تجريبي[هة]?|ان|من|مع|في|على|عن|او|و|حجم|مقاس|لون)$/u;
/** One plain Arabic or Latin word or two («أسود», «أزرق غامق», «Apple»): what a player can type. */
const SHORT_FACT = /^[\p{L}][\p{L}\d]*(?: [\p{L}\d]+)?$/u;

type Question = { prompt: string; answers: string[] };

/** From what the listing itself says: its colour, brand or condition, or else its name. */
export function suggestedQuestion(data: Record<string, unknown> | null | undefined): Question | undefined {
  const title = String(data?.title ?? "").replace(/\s+/g, " ").trim();
  const attributes = (data?.attributes && typeof data.attributes === "object" ? data.attributes : {}) as Record<string, unknown>;
  const fact = (...keys: string[]) => {
    for (const key of keys) {
      const value = String(attributes[key] ?? "").replace(/\s+/g, " ").trim();
      if (value.length >= 2 && value.length <= 24 && SHORT_FACT.test(value)) return value;
    }
    return undefined;
  };
  const colour = fact("color", "colour", "اللون");
  const brand = fact("brand", "make", "manufacturer", "الماركة");
  const condition = String(attributes.condition ?? "").trim();
  const facts: { ask: (about: string) => string; answers: string[] }[] = [];
  if (colour) facts.push({ ask: (about) => `ما لون ${about}؟`, answers: [colour] });
  if (brand) facts.push({ ask: (about) => `ما ماركة ${about}؟`, answers: [brand] });
  if (/^(?:new$|جديد)/iu.test(condition)) facts.push({ ask: (about) => `هل ${about} جديد أم مستعمل؟`, answers: ["جديد", "جديدة", "new"] });
  if (/^(?:used$|مستعمل|مستخدم)/iu.test(condition)) facts.push({ ask: (about) => `هل ${about} جديد أم مستعمل؟`, answers: ["مستعمل", "مستعملة", "مستخدم", "used"] });
  // «هل «كرسي مستعمل» جديد أم مستعمل؟» answers itself: a fact the name does not say comes first, and otherwise the name is left out.
  const named = ` ${normalizeBirdAnswer(title)} `;
  const told = (answers: string[]) => answers.some((answer) => named.includes(` ${normalizeBirdAnswer(answer)} `));
  const untold = facts.find((item) => !told(item.answers));
  if (untold) return { prompt: untold.ask(title && title.length <= 100 ? `«${title}»` : "هذا المنتج"), answers: untold.answers };
  if (facts[0]) return { prompt: facts[0].ask("هذا المنتج"), answers: facts[0].answers };
  const words = title.split(" ").map((word) => word.replace(/[\p{P}\p{S}]+/gu, "")).filter((word) => word.length > 2 && !/^\d+$/u.test(word) && !NOT_A_NAME.test(normalizeBirdAnswer(word)));
  if (!words.length) return undefined;
  const answers = [words[0]!, words.slice(0, 2).join(" "), ...(title.length <= 60 ? [title] : [])];
  return { prompt: "ما المنتج الذي يحمله لك جاسم الطائر؟", answers: [...new Set(answers)] };
}

/**
 * Fills only what the draft lacks and the seller did not just say. Returns the words that tell them
 * what was suggested, or nothing when nothing was.
 */
export async function fillBirdDraft(input: { actorId: string; id: string; said: BirdDraftPatch; saidQuestion: boolean }): Promise<string> {
  const draft = await loadOwnBirdCampaign(input.actorId, input.id);
  if (!draft || draft.status !== "DRAFT") return "";
  const missing = new Set(draftMissing(draft));
  const filled: string[] = [];
  const apply = async (patch: BirdDraftPatch, words: string) => {
    try {
      await updateBirdCampaign({ actorId: input.actorId, id: input.id, patch });
      filled.push(words);
    } catch (error) {
      // A listing's words the bird cannot carry (a link, a number) leave that field to the seller.
      if (!(error instanceof BirdError)) throw error;
    }
  };
  const mechanic = input.said.mechanic ?? draft.mechanic;
  if (missing.has("QUESTION") && !input.saidQuestion && (mechanic === "SINGLE_QUESTION" || mechanic === "FIRST_N")) {
    const [row] = await db.select({ data: offers.data }).from(offers).where(and(eq(offers.id, draft.listingId), eq(offers.sellerId, input.actorId)));
    const question = suggestedQuestion(row?.data as Record<string, unknown> | undefined);
    if (question) await apply({ rules: { stages: [question] } }, `السؤال «${question.prompt}» وإجابته «${question.answers[0]}»`);
  }
  if (missing.has("REWARD") && !input.said.rewardKind)
    await apply({ rewardKind: SUGGESTED_REWARD.kind, rewardLabel: SUGGESTED_REWARD.label, rewardValueMinor: null }, `الجائزة «${SUGGESTED_REWARD.label}»`);
  if (missing.has("WINNERS") && input.said.inventoryTotal === undefined && !input.said.unlimited)
    await apply({ inventoryTotal: SUGGESTED_WINNERS }, `${SUGGESTED_WINNERS} فائزين`);
  return filled.length ? `اقترحت لك: ${filled.join("، ")}. عدّل ما تريد من البطاقة.` : "";
}
