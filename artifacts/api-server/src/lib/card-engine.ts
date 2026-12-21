/**
 * Smart card engine — the composer (docs/smart-card-engine/DESIGN-AR.md, stage 1A).
 *
 * One place decides how a server-built card is presented:
 *  - its vertical (from the listings' persisted category, fulfilment and title — never from the model);
 *  - its subject (one product, a set, a store, a service);
 *  - its interactive stage, which is a pure *projection* of the card's own option sections
 *    (CUSTOMIZER / VARIANT_PICKER): it is derived again after every event, so it can never disagree
 *    with the selection, and it never carries a price (the quote does);
 *  - its size, so the card is neither too big nor too small on a phone (390px) or a desktop (1440px).
 *
 * Pure functions only: no database, no network, no model. The builders call `composeCard` last.
 */
import { cartAvailable, commerceMode } from "./commerce-mode";
import {
  SMART_LAYER_CATEGORIES,
  SMART_OUTFIT_SLOTS,
  SmartStoreCard,
  type SMART_CARD_SUBJECTS,
  type SMART_STORE_VERTICALS,
  type SmartSection,
} from "@workspace/api-zod/smart-store-card";

export type Vertical = (typeof SMART_STORE_VERTICALS)[number];
export type Subject = (typeof SMART_CARD_SUBJECTS)[number];
type Stage = Extract<SmartSection, { kind: "STAGE" }>;
type LayerCategory = (typeof SMART_LAYER_CATEGORIES)[number];
type OutfitSlot = (typeof SMART_OUTFIT_SLOTS)[number];
type OptionSection = Extract<SmartSection, { kind: "CUSTOMIZER" | "VARIANT_PICKER" }>;
type StageOption = { id: string; label: string; color?: string; available?: boolean; selected: boolean };
/** Customizer options carry no availability flag: an issued customizer option is selectable. */
const selectable = (group: OptionSection): StageOption[] => (group.options as StageOption[]).filter((option) => option.available !== false);

/** What the composer may read of a listing: persisted fields only. */
export type ListingSignals = {
  categoryId?: string | null;
  category?: string | null;
  title: string;
  fulfilmentType?: string | null;
};

// ─── Vertical ───────────────────────────────────────────────────────────────────────────────────

const CATEGORY_VERTICAL: Record<string, Vertical> = {
  fashion: "FASHION",
  electronics: "ELECTRONICS",
  cars: "VEHICLES",
  home: "FURNITURE",
  services: "SERVICES",
  "digital-services": "SERVICES",
};

/** Keyword families for listings filed under a broad category ("other", "property"…). Arabic first. */
const KEYWORDS: readonly (readonly [Vertical, RegExp])[] = [
  ["FOOD", /برغر|برجر|بيتزا|شاورما|وجب[ةه]|ساندو[يت]ش|فلافل|مطعم|حلويات|كيك|معجنات|burger|pizza|shawarma|sandwich|meal|restaurant|dessert|cake/i],
  ["OCCASION", /زفاف|عرس|خطوبة|سهرة|مناسب[ةه]|تخرج|wedding|engagement|evening gown|party/i],
  ["GIFTS", /هدي[ةه]|هدايا|باقة ورد|ورود|gift|bouquet/i],
  ["ACCESSORIES", /ساع[ةه]|حقيب[ةه]|شنط[ةه]|نظار[ةه]|إكسسوار|اكسسوار|خاتم|قلاد[ةه]|watch|handbag|sunglasses|accessor|necklace|ring\b/i],
  ["FURNITURE", /كنب[ةه]?|أريك[ةه]|اريك[ةه]|طاول[ةه]|كرسي|سرير|خزان[ةه]|أثاث|اثاث|sofa|couch|table|chair|bed\b|wardrobe|furniture/i],
  ["FASHION", /فستان|قميص|تي ?شيرت|بنطال|جاكيت|عباي[ةه]|حذاء|ملابس|dress|shirt|t-?shirt|trousers|jacket|abaya|shoes|clothing/i],
  ["ELECTRONICS", /هاتف|جوال|موبايل|لابتوب|حاسوب|كمبيوتر|سماع[ةه]|شاش[ةه]|تلفزيون|phone|laptop|computer|headphone|monitor|tv\b/i],
];

function verticalOf(listing: ListingSignals): Vertical {
  if (listing.fulfilmentType === "SERVICE") return "SERVICES";
  const text = `${listing.title} ${listing.category ?? ""}`;
  // The seller's own category decides; words decide only for broad categories ("other", "property"…).
  const mapped = listing.categoryId ? CATEGORY_VERTICAL[listing.categoryId] : undefined;
  if (mapped) return mapped;
  for (const [vertical, pattern] of KEYWORDS) if (pattern.test(text)) return vertical;
  return "GENERAL";
}

/** The card's vertical: the most common among its listings; a tie goes to the first listing's. */
export function classifyVertical(listings: readonly ListingSignals[]): Vertical {
  if (!listings.length) return "GENERAL";
  const counts = new Map<Vertical, number>();
  const each = listings.map(verticalOf);
  for (const vertical of each) counts.set(vertical, (counts.get(vertical) ?? 0) + 1);
  let best = each[0]!;
  for (const [vertical, count] of counts) if (count > (counts.get(best) ?? 0)) best = vertical;
  return best;
}

// ─── Stage: a projection of the card's own options ──────────────────────────────────────────────

const LAYER_WORDS: readonly (readonly [LayerCategory, RegExp])[] = [
  ["patty", /لحم|قطع[ةه]|برغر|برجر|دجاج|بيف|patty|beef|chicken|meat/i],
  ["cheese", /جبن[ةه]?|شيدر|cheese|cheddar/i],
  ["lettuce", /خس|lettuce/i],
  ["tomato", /طماطم|بندور[ةه]|tomato/i],
  ["onion", /بصل|onion/i],
  ["sauce", /صوص|صلص[ةه]|مايونيز|كاتشب|sauce|mayo|ketchup/i],
];
/** Groups that are about the meal around the item (sides, drinks), not inside it: never layers. */
const MEAL_GROUP = /جانبي|مشروب|وجب[ةه]|كومبو|side|drink|combo|meal/i;
const LAYER_COLOR: Record<LayerCategory, string> = {
  bun_top: "#D9A35B", bun_bottom: "#C98B45", patty: "#6B3A22", cheese: "#F2C230", lettuce: "#5FA83A", tomato: "#D8452F", onion: "#E9D8E4", sauce: "#B5402A", extra: "#C9A25E",
};
const SLOT_WORDS: readonly (readonly [OutfitSlot, RegExp])[] = [
  ["headwear", /قبع[ةه]|طاقي[ةه]|شماغ|غتر[ةه]|حجاب|hat|cap|headwear|scarf/i],
  ["outerwear", /جاكيت|معطف|كوت|سترة|عباي[ةه]|jacket|coat|outerwear|abaya/i],
  ["bottom", /بنطال|تنور[ةه]|جينز|شورت|trousers|pants|skirt|jeans|shorts/i],
  ["shoes", /حذاء|أحذي[ةه]|احذي[ةه]|جزم[ةه]|shoes|sneakers|boots/i],
  ["top", /قميص|تي ?شيرت|بلوز[ةه]|فستان|كنزة|shirt|t-?shirt|blouse|top|dress/i],
];
const FINISH_WORDS = /لون|ألوان|الوان|قماش|خام[ةه]|تشطيب|معدن|خشب|color|colour|finish|fabric|material/i;
const NEUTRAL = ["#1F2A44", "#C9A25E", "#8A94A6", "#E8E2D4", "#4A5568", "#9C6B3F"];

function colorOf(option: { color?: string }, fallback: string) {
  return option.color && /^#[0-9a-fA-F]{6}$/.test(option.color) ? option.color : fallback;
}
function layerCategory(label: string): LayerCategory {
  for (const [category, pattern] of LAYER_WORDS) if (pattern.test(label)) return category;
  return "extra";
}
function slotOf(label: string): OutfitSlot | undefined {
  for (const [slot, pattern] of SLOT_WORDS) if (pattern.test(label)) return slot;
  return undefined;
}
const optionSections = (card: SmartStoreCard) =>
  card.sections.filter((section): section is OptionSection => section.kind === "CUSTOMIZER" || (section.kind === "VARIANT_PICKER" && section.style !== "STEPPER"));

/**
 * The stage for this card, or undefined when its real options cannot drive one. Never invents an
 * element: every layer / slot option / finish points at an option the server already issued.
 */
export function deriveStage(card: SmartStoreCard, vertical: Vertical = card.vertical): Stage | undefined {
  const groups = optionSections(card);
  if (!groups.length) return undefined;
  if (vertical === "FOOD") {
    const customizers = groups.filter((group): group is Extract<OptionSection, { kind: "CUSTOMIZER" }> => group.kind === "CUSTOMIZER" && !MEAL_GROUP.test(group.label));
    const layers = customizers
      .flatMap((group) => group.options.map((option) => ({ group, option })))
      .slice(0, 16)
      .map(({ group, option }) => {
        // The option's own name decides; the group's name ("تخصيص البرغر") only when the option says nothing.
        const own = layerCategory(option.label);
        const category = own === "extra" ? layerCategory(group.label.replace(/برغر|برجر|burger/gi, "")) : own;
        // A single-choice group (e.g. the patty) always holds one layer; add-ons are optional.
        return { groupId: group.groupId, optionId: option.id, label: option.label, category, color: LAYER_COLOR[category], required: !group.multi, active: option.selected };
      });
    return layers.length ? { kind: "STAGE", mode: "LAYERED_STACK", layers } : undefined;
  }
  const finish = groups.find((group) => FINISH_WORDS.test(group.label) || (group.kind === "VARIANT_PICKER" && group.style === "SWATCH"));
  const finishOptions = finish ? selectable(finish).slice(0, 12).map((option, index) => ({ optionId: option.id, label: option.label, color: colorOf(option, NEUTRAL[index % NEUTRAL.length]!), active: option.selected })) : [];
  if (vertical === "FASHION" || vertical === "OCCASION") {
    const used = new Set<OutfitSlot>();
    const outfit: NonNullable<Stage["outfit"]> = [];
    for (const group of groups) {
      const slot = slotOf(group.label) ?? (group.options.length ? slotOf(group.options[0]!.label) : undefined);
      if (!slot || used.has(slot)) continue;
      const options = selectable(group).slice(0, 12).map((option, index) => ({ optionId: option.id, label: option.label, color: colorOf(option, NEUTRAL[index % NEUTRAL.length]!), active: option.selected }));
      if (!options.length) continue;
      used.add(slot);
      outfit.push({ slot, groupId: group.groupId, label: group.label.slice(0, 40), options });
      if (outfit.length === 5) break;
    }
    if (outfit.length) return { kind: "STAGE", mode: "MANNEQUIN", outfit };
  }
  // A product studio: the product's real photo with one colour / material group (furniture, electronics,
  // accessories, a single garment…). The mannequin is only for a real outfit (named garment groups).
  // Not for services or vehicles: a generic studio drawing would misrepresent them.
  if (!finish || !finishOptions.length || vertical === "SERVICES" || vertical === "VEHICLES") return undefined;
  return { kind: "STAGE", mode: "PRODUCT_STUDIO", finishes: { groupId: finish.groupId, label: finish.label.slice(0, 40), options: finishOptions } };
}

// ─── Subject and size ───────────────────────────────────────────────────────────────────────────

export function subjectFor(card: SmartStoreCard, hint?: Subject): Subject {
  const single = card.sections.some((section) => section.kind === "PRODUCT_DETAIL");
  if (hint === "STORE" && !single) return "STORE";
  if (card.vertical === "SERVICES" && single) return "SERVICE";
  if (hint === "SERVICE" && single) return "SERVICE";
  return single ? "PRODUCT" : "PRODUCT_SET";
}

/**
 * COMPACT ≈ 360px, MEDIUM ≈ 480px, WIDE ≈ 680px on a desktop; every size is the full column on a phone.
 * A stage or a set of three or more needs room; one product with photos is medium; a text-only
 * product or service stays compact.
 */
export function sizeFor(card: SmartStoreCard, subject: Subject, stage: Stage | undefined) {
  if (stage || subject === "STORE") return "WIDE" as const;
  const grid = card.sections.find((section) => section.kind === "PRODUCT_GRID");
  if (grid && grid.kind === "PRODUCT_GRID") return grid.products.length >= 3 ? ("WIDE" as const) : ("MEDIUM" as const);
  if (card.sections.some((section) => section.kind === "BUNDLE_BUILDER")) return "WIDE" as const;
  const hero = card.sections.find((section) => section.kind === "HERO_GALLERY");
  return hero ? ("MEDIUM" as const) : ("COMPACT" as const);
}

const ACTION_LABEL: Partial<Record<Vertical, string>> = { FOOD: "أضف الطلب إلى السلة", SERVICES: "اطلب الخدمة" };

// ─── Compose ────────────────────────────────────────────────────────────────────────────────────

/**
 * Final step of every builder, and again after every event: sets the vertical (when the builder
 * knows the listings), the subject, the stage (re-projected from the selection) and the size.
 * Nothing priced changes here; the quote stays the server's own computation.
 */
export function composeCard(card: SmartStoreCard, input: { listings?: readonly ListingSignals[]; subject?: Subject } = {}): SmartStoreCard {
  const next: SmartStoreCard = structuredClone(card);
  if (input.listings?.length) next.vertical = classifyVertical(input.listings);
  const stage = deriveStage(next);
  const others = next.sections.filter((section) => section.kind !== "STAGE");
  // The product picture leads, then its name and price, then the stage (then the remaining options).
  const detailAt = others.findIndex((section) => section.kind === "PRODUCT_DETAIL");
  const heroAt = detailAt >= 0 ? detailAt : others.findIndex((section) => section.kind === "HERO_GALLERY");
  // A card already at the section limit keeps its sections and shows no stage (never drops content).
  const staged = stage && others.length < 16 ? stage : undefined;
  next.sections = staged ? [...others.slice(0, heroAt + 1), staged, ...others.slice(heroAt + 1)] : others;
  const subject = subjectFor(next, input.subject ?? card.subject);
  next.subject = subject;
  next.presentation = { size: sizeFor(next, subject, staged), stage: staged?.mode ?? "GALLERY" };
  if (next.store.mode === "SELL_INSIDE_JASSIM") {
    const kind = next.primaryAction.kind;
    // Contact-first release: a Jassim seller's card leads to contacting the seller, never a cart or
    // an order review. The dormant checkout mode keeps the original actions.
    if (!cartAvailable() && (kind === "ADD_TO_CART" || kind === "REVIEW_ORDER" || kind === "CONTACT_SELLER"))
      next.primaryAction = { kind: "CONTACT_SELLER", label: "تواصل مع البائع" };
    else if (cartAvailable() && (kind === "ADD_TO_CART" || kind === "CONTACT_SELLER" || (kind === "REVIEW_ORDER" && commerceMode() !== "CHECKOUT")))
      next.primaryAction = { kind: "ADD_TO_CART", label: ACTION_LABEL[next.vertical] ?? "إضافة إلى السلة" };
  }
  return SmartStoreCard.parse(next);
}
