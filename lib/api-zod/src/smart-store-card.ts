/**
 * Smart store cards — the shared contract between the server and the conversation UI.
 * See docs/design/SMART-STORE-CARDS-BRIEF.md (sections 2 and 5).
 *
 * The server builds every card from persisted store data. The browser renders sections in order,
 * never invents a value a section does not carry, and sends back only `CardEvent`s — no free text,
 * no prices. A card's final total is the server's `quote` with `final: true`.
 */
import { z } from "zod";

const text = (max: number) => z.string().min(1).max(max);
const id = z.string().min(1).max(80).regex(/^[A-Za-z0-9_.:-]+$/);

export const SmartMoney = z
  .object({ minor: z.number().int(), currency: z.string().regex(/^[A-Z]{3}$/), scale: z.number().int().min(0).max(3), label: text(40) })
  .strict();
export const SmartMedia = z
  .object({
    url: z.string().max(1000).regex(/^(?:https:\/\/|\/)[^\s"'<>]+$/),
    alt: text(200),
    kind: z.enum(["IMAGE", "VIDEO", "MODEL_3D"]),
    illustrative: z.boolean().optional(),
  })
  .strict();

export const SMART_STORE_VERTICALS = ["FASHION", "FOOD", "FURNITURE", "OCCASION", "ACCESSORIES", "GIFTS", "ELECTRONICS", "VEHICLES", "SERVICES", "GENERAL"] as const;

/** Card engine v2: what the card is about, how big it renders, and which interactive stage it uses. */
export const SMART_CARD_SUBJECTS = ["PRODUCT", "PRODUCT_SET", "STORE", "SERVICE"] as const;
export const SMART_CARD_SIZES = ["COMPACT", "MEDIUM", "WIDE"] as const;
export const SMART_CARD_STAGES = ["LAYERED_STACK", "MANNEQUIN", "PRODUCT_STUDIO", "GALLERY"] as const;
export const SMART_LAYER_CATEGORIES = ["bun_top", "bun_bottom", "patty", "cheese", "lettuce", "tomato", "onion", "sauce", "extra"] as const;
export const SMART_OUTFIT_SLOTS = ["headwear", "top", "outerwear", "bottom", "shoes"] as const;
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

const option = z
  .object({ id, label: text(60), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), price: SmartMoney.optional(), delta: SmartMoney.optional(), available: z.boolean(), selected: z.boolean() })
  .strict();

export const SmartSection = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("UNDERSTOOD_REQUEST"), chips: z.array(z.object({ id, label: text(60) }).strict()).max(8) }).strict(),
  z.object({ kind: z.literal("CATEGORY_TABS"), tabs: z.array(z.object({ id, label: text(40), selected: z.boolean() }).strict()).min(1).max(12) }).strict(),
  z.object({ kind: z.literal("HERO_GALLERY"), media: z.array(SmartMedia).min(1).max(12) }).strict(),
  z
    .object({
      kind: z.literal("PRODUCT_GRID"),
      products: z
        .array(z.object({ id, title: text(120), price: SmartMoney, media: SmartMedia, available: z.boolean(), selected: z.boolean().optional(), swatches: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).max(8).optional() }).strict())
        .min(1)
        .max(24),
    })
    .strict(),
  z
    .object({
      kind: z.literal("PRODUCT_DETAIL"),
      productId: id,
      title: text(160),
      subtitle: z.string().max(300).optional(),
      price: SmartMoney,
      // Present only when the store's own records hold reviews; never a placeholder.
      rating: z.object({ value: z.number().min(0).max(5), count: z.number().int().positive() }).strict().optional(),
      media: z.array(SmartMedia).max(12),
    })
    .strict(),
  z.object({ kind: z.literal("VARIANT_PICKER"), groupId: id, label: text(40), style: z.enum(["SWATCH", "CHIP", "SIZE", "STEPPER"]), options: z.array(option).min(1).max(24) }).strict(),
  z
    .object({
      kind: z.literal("CUSTOMIZER"),
      groupId: id,
      label: text(40),
      multi: z.boolean(),
      // `available: false` (1B): the seller marked this value out of stock; shown, not selectable.
      options: z.array(z.object({ id, label: text(60), media: SmartMedia.optional(), delta: SmartMoney.optional(), available: z.boolean().optional(), selected: z.boolean() }).strict()).min(1).max(24),
      /** 1B: the seller's rule for this group (a stored listing option group). */
      required: z.boolean().optional(),
      max: z.number().int().min(1).max(24).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("BUNDLE_BUILDER"),
      label: text(60),
      slots: z.array(z.object({ slotId: id, label: text(40), item: z.object({ id, title: text(120), price: SmartMoney, media: SmartMedia }).strict().optional() }).strict()).min(1).max(8),
      compatibility: z.object({ status: z.enum(["COMPATIBLE", "INCOMPATIBLE", "NOT_VERIFIED"]), note: z.string().max(200).optional() }).strict().optional(),
    })
    .strict(),
  z.object({ kind: z.literal("SPECS"), rows: z.array(z.object({ label: text(40), value: text(80) }).strict()).min(1).max(16) }).strict(),
  z.object({ kind: z.literal("POLICIES"), items: z.array(z.object({ icon: z.enum(["DELIVERY", "WARRANTY", "RETURNS", "PAYMENT"]), label: text(80) }).strict()).min(1).max(6) }).strict(),
  z.object({ kind: z.literal("RECOMMENDATIONS"), label: text(60), items: z.array(z.object({ id, title: text(120), media: SmartMedia }).strict()).min(1).max(12) }).strict(),
  z.object({ kind: z.literal("MEDIA_3D"), model: SmartMedia, arAvailable: z.boolean() }).strict(),
  z.object({ kind: z.literal("TRY_ON"), available: z.literal(false), reason: text(200) }).strict(),
  /**
   * Card engine v2 — the interactive stage. Every element points at a real option of a CUSTOMIZER or
   * VARIANT_PICKER of this card (groupId + optionId); tapping it sends SELECT_OPTION and the server
   * returns the card with `active` and the quote recomputed. The stage never carries a price.
   */
  z
    .object({
      kind: z.literal("STAGE"),
      mode: z.enum(["LAYERED_STACK", "MANNEQUIN", "PRODUCT_STUDIO"]),
      layers: z.array(z.object({ groupId: id, optionId: id, label: text(60), category: z.enum(SMART_LAYER_CATEGORIES), color: hex, required: z.boolean(), active: z.boolean() }).strict()).max(16).optional(),
      outfit: z.array(z.object({ slot: z.enum(SMART_OUTFIT_SLOTS), groupId: id, label: text(40), options: z.array(z.object({ optionId: id, label: text(60), color: hex, active: z.boolean() }).strict()).min(1).max(12) }).strict()).max(5).optional(),
      finishes: z.object({ groupId: id, label: text(40), options: z.array(z.object({ optionId: id, label: text(60), color: hex, active: z.boolean() }).strict()).min(1).max(12) }).strict().optional(),
    })
    .strict(),
]);

/** The seven merchant store themes, chosen by the owner and saved on the store (colours live in the web app). */
export const STORE_THEME_PRESET_IDS = ["WARM_CRAFT", "MINIMAL_EDITORIAL", "TECH_SLATE", "ORGANIC_HOME", "FRESH_MARKET", "TRUST_SERVICE", "NAVY_GOLD"] as const;
export type StoreThemeId = (typeof STORE_THEME_PRESET_IDS)[number];

export const SmartStoreCard = z
  .object({
    cardId: id,
    revision: z.number().int().min(1),
    vertical: z.enum(SMART_STORE_VERTICALS),
    store: z
      // An individual selling their own item (no business, no Connect) is a first-class seller.
      .object({ name: text(120), kind: z.enum(["INDIVIDUAL", "BUSINESS"]), logoUrl: SmartMedia.shape.url.optional(), sponsored: z.boolean(), verified: z.boolean(), mode: z.enum(["SELL_INSIDE_JASSIM", "BUY_ON_MERCHANT_WEBSITE", "MERCHANT_SYSTEM"]), themeId: z.enum(STORE_THEME_PRESET_IDS).optional() })
      .strict(),
    source: z.object({ kind: z.literal("MERCHANT_SYSTEM"), checkedAt: z.string().datetime() }).strict().optional(),
    sections: z.array(SmartSection).max(16),
    primaryAction: z.object({ kind: z.enum(["ADD_TO_CART", "REVIEW_ORDER", "REQUEST_QUOTE", "BOOK_TEST_DRIVE", "OPEN_MERCHANT_SITE", "CONTACT_SELLER"]), label: text(40) }).strict(),
    quote: z
      .object({ total: SmartMoney, lines: z.array(z.object({ label: text(80), amount: SmartMoney }).strict()).max(24), final: z.boolean(), expiresAt: z.string().datetime().optional() })
      .strict()
      .optional(),
    status: z.enum(["READY", "LOADING", "STALE", "UNAVAILABLE", "ERROR"]),
    notice: z.string().max(300).optional(),
    /** Card engine v2 (optional for older cards): the subject, the rendered size and the stage. */
    subject: z.enum(SMART_CARD_SUBJECTS).optional(),
    presentation: z.object({ size: z.enum(SMART_CARD_SIZES), stage: z.enum(SMART_CARD_STAGES) }).strict().optional(),
  })
  .strict();

const ref = { cardId: id, revision: z.number().int().min(1) };
export const CardEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("SELECT_TAB"), ...ref, tabId: id }).strict(),
  z.object({ type: z.literal("SELECT_PRODUCT"), ...ref, productId: id }).strict(),
  z.object({ type: z.literal("SELECT_OPTION"), ...ref, groupId: id, optionId: id, selected: z.boolean() }).strict(),
  z.object({ type: z.literal("SET_QUANTITY"), ...ref, productId: id, quantity: z.number().int().min(0).max(99) }).strict(),
  z.object({ type: z.literal("FILL_SLOT"), ...ref, slotId: id, productId: id }).strict(),
  z.object({ type: z.literal("REFINE_REMOVE"), ...ref, chipId: id }).strict(),
  z.object({ type: z.literal("PRIMARY_ACTION"), ...ref }).strict(),
  z.object({ type: z.literal("FAVORITE"), cardId: id, productId: id, on: z.boolean() }).strict(),
  z.object({ type: z.literal("SHARE"), cardId: id, productId: id }).strict(),
]);

export type SmartMoney = z.infer<typeof SmartMoney>;
export type SmartMedia = z.infer<typeof SmartMedia>;
export type SmartSection = z.infer<typeof SmartSection>;
export type SmartStoreCard = z.infer<typeof SmartStoreCard>;
export type CardEvent = z.infer<typeof CardEvent>;
