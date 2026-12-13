/**
 * Jassim Ads — one sponsored shelf, four shapes (owner decision 2026-12-13).
 *
 * The owner asked for one shared surface inside the JassimAI conversation, not four ad systems.
 * This module is that surface's configuration: the four campaign types share the same card renderer,
 * the same serving engine (`displayPlacementCards`) and the same catalog. Only the shape of the card
 * changes — a store card, a featured store, a category header, a seasonal banner.
 *
 * Two jobs, both server-side:
 *  1. The seller's side (`shelfCard`, `answerShelfQuestion`): what the type does, what it costs in
 *     this market, how it differs from its nearest neighbour. Every amount comes from the catalog
 *     rows the caller read; this file holds no price.
 *  2. The viewer's side (`shelfShape`): which shape the shared surface draws for a placement, and
 *     how many tiles. It is the only thing the client reads to pick a layout.
 *
 * Rules kept here:
 *  - a type is offered only when it has a serving surface (`placementIsServed`), so a price alone
 *    never makes something for sale;
 *  - no view, click or sale is promised;
 *  - nothing is called the best option.
 *
 * Pure and deterministic: no database, no clock, no model.
 */
import { AD_PLACEMENT_LABELS, placementIsServed } from "./catalog-cells.ts";
import { placementNamed, placementPrices, PLACEMENT_BENEFIT } from "./ads-advice.ts";
import type { CatalogRow } from "./conversational-campaign.ts";

/** The four types the shared shelf draws. */
export const SHELF_PLACEMENTS = ["STORE_BOOST", "FEATURED_STORE", "CATEGORY_SPONSORSHIP", "SEASONAL"] as const;
export type ShelfPlacement = (typeof SHELF_PLACEMENTS)[number];

/** The four shapes of the same card. The client switches on this value only. */
export type ShelfShape = "STORE_CARD" | "STORE_HERO" | "CATEGORY_HEADER" | "SEASONAL_BANNER";

export type ShelfProfile = {
  placement: ShelfPlacement;
  subject: "LISTING" | "STORE";
  shape: ShelfShape;
  maxTiles: number;
  title: string;
  caption: string;
  features: readonly string[];
  /** The type it is most often confused with, and the one-line difference. */
  differsFrom: { placement: ShelfPlacement; difference: string };
};

export const SHELF_PROFILES: Readonly<Record<ShelfPlacement, ShelfProfile>> = {
  STORE_BOOST: {
    placement: "STORE_BOOST",
    subject: "STORE",
    shape: "STORE_CARD",
    maxTiles: 2,
    title: "ترويج متجر",
    caption: "بطاقة متجرك تظهر داخل المحادثة كتوصية عامة في سوقك.",
    features: [
      "البطاقة تحمل صورة منتج من متجرك واسم المتجر وشارة «إعلان».",
      "تظهر لمن هم في سوقك، ولا تظهر لك إعلاناتك أنت.",
      "تظهر في المحادثة فقط، ولا تحل محل النتائج العضوية.",
    ],
    differsFrom: {
      placement: "FEATURED_STORE",
      difference: "ترويج متجر يعرض بطاقة عادية بين التوصيات، ومتجر مميز يأخذ موضعًا واحدًا بارزًا وحده.",
    },
  },
  FEATURED_STORE: {
    placement: "FEATURED_STORE",
    subject: "STORE",
    shape: "STORE_HERO",
    maxTiles: 1,
    title: "متجر مميز",
    caption: "موضع واحد بارز يحتكر متجرك وحده، بلا منافسة من متجر آخر في الموضع نفسه.",
    features: [
      "موضع واحد فقط: متجر واحد مميز في الوقت نفسه في السوق.",
      "البطاقة أكبر وتأخذ أعلى السطح المشترك.",
      "صورة المتجر تأتي من أحدث منتج منشور له.",
    ],
    differsFrom: {
      placement: "STORE_BOOST",
      difference: "متجر مميز يحتكر موضعًا واحدًا بارزًا، وترويج متجر يظهر بين بطاقات أخرى.",
    },
  },
  CATEGORY_SPONSORSHIP: {
    placement: "CATEGORY_SPONSORSHIP",
    subject: "LISTING",
    shape: "CATEGORY_HEADER",
    maxTiles: 3,
    title: "رعاية فئة",
    caption: "رأس الفئة يحمل اسم منتجك عندما يفتح المشاهد هذه الفئة في محادثته.",
    features: [
      "يظهر لمن يفتح الفئة التي رعيتها في محادثته فقط.",
      "رأس واضح باسم الفئة وشارة «إعلان».",
      "إن لم يكن سياق المشاهد في فئتك، لا يظهر إعلانك.",
    ],
    differsFrom: {
      placement: "SEASONAL",
      difference: "رعاية فئة مرتبطة بفئة واحدة يفتحها المشاهد، والحملة الموسمية مرتبطة بموعد لا بفئة.",
    },
  },
  SEASONAL: {
    placement: "SEASONAL",
    subject: "LISTING",
    shape: "SEASONAL_BANNER",
    maxTiles: 2,
    title: "حملة موسمية",
    caption: "شريط موسمي داخل المحادثة لمن هم في سوقك، بلا ربط بفئة معينة.",
    features: [
      "شريط عريض في السطح المشترك، بشارة «إعلان».",
      "لا يحتاج فئة: يظهر لمن هم في سوقك.",
      "المدة تحدد الموسم الذي تغطيه الحملة، لا أكثر.",
    ],
    differsFrom: {
      placement: "CATEGORY_SPONSORSHIP",
      difference: "الحملة الموسمية لا تحتاج فئة، ورعاية الفئة لا تظهر إلا لمن يفتح فئتك.",
    },
  },
};

export function isShelfPlacement(placement: string): placement is ShelfPlacement {
  return (SHELF_PLACEMENTS as readonly string[]).includes(placement);
}

/** The shelf shape a seller named in this sentence, or null. */
export function shelfPlacementNamed(message: string): ShelfPlacement | null {
  const placement = placementNamed(message);
  return placement && isShelfPlacement(placement) ? placement : null;
}

/** The shape the shared surface draws for one placement; null when the placement has no shelf. */
export function shelfShape(placement: string): { shape: ShelfShape; maxTiles: number; subject: "LISTING" | "STORE" } | null {
  if (!isShelfPlacement(placement)) return null;
  const profile = SHELF_PROFILES[placement];
  return { shape: profile.shape, maxTiles: profile.maxTiles, subject: profile.subject };
}

export type ShelfAdviceInput = {
  rows: readonly CatalogRow[];
  minorUnitScale: number;
  currencyCode: string;
};

export type ShelfCard = {
  kind: "ADS_SHELF";
  placement: ShelfPlacement;
  title: string;
  caption: string;
  shape: ShelfShape;
  maxTiles: number;
  subject: "LISTING" | "STORE";
  features: string[];
  /** Approved prices, read from the catalog rows of this market. Never a literal in this file. */
  prices: string[];
  /** True only when the placement has a serving surface and at least one approved, open cell. */
  forSale: boolean;
  note: string | null;
};

/**
 * The seller-facing card for one type. Prices and durations come from `rows`; if the market holds no
 * row, the card says so instead of showing an amount.
 */
export function shelfCard(placement: ShelfPlacement, input: ShelfAdviceInput): ShelfCard {
  const profile = SHELF_PROFILES[placement];
  const prices = placementPrices(placement, input);
  const served = placementIsServed(placement);
  const open = prices.some((price) => price.available);
  const note = !served
    ? "الموضع مسجّل بسعر معتمد، لكنه غير مهيّأ للعرض بعد؛ لا يُباع حتى يكتمل."
    : !prices.length
      ? "لا يوجد سعر معتمد لهذا النوع في سوقك الآن."
      : open
        ? null
        : "السعر معتمد، لكن هذا النوع غير مفتوح للبيع الآن.";
  return {
    kind: "ADS_SHELF",
    placement,
    title: profile.title,
    caption: profile.caption,
    shape: profile.shape,
    maxTiles: profile.maxTiles,
    subject: profile.subject,
    features: [...profile.features],
    prices: prices.map((price) => price.label),
    forSale: served && open,
    note,
  };
}

/** All four types side by side, in the catalog's own amounts. Never ranked. */
export function shelfComparisonText(input: ShelfAdviceInput): string {
  const lines = SHELF_PLACEMENTS.map((placement) => {
    const card = shelfCard(placement, input);
    const priceText = card.prices.length ? card.prices.join("، ") : "لا يوجد سعر معتمد في سوقك";
    const status = card.forSale ? "" : " (غير معروض للبيع الآن)";
    return `• ${AD_PLACEMENT_LABELS[placement]}${status}: ${card.caption} السعر: ${priceText}.`;
  });
  return [
    "الأنواع الأربعة كلها على السطح نفسه داخل المحادثة، والشكل يتغير بحسب النوع:",
    ...lines,
    "ليس أحدها أفضل دائمًا: اختر حسب ما تريد إبرازه. السعر لا يضمن مشاهدات أو مبيعات.",
  ].join("\n");
}

/**
 * One answer about one of the four types. Returns null when the sentence names no shelf type, so the
 * rest of the conversation keeps its routing.
 */
export function answerShelfQuestion(
  message: string,
  input: ShelfAdviceInput,
): { kind: "SHELF"; placement: ShelfPlacement; card: ShelfCard; text: string } | null {
  const placement = placementNamed(message);
  if (!placement || !isShelfPlacement(placement)) return null;
  const card = shelfCard(placement, input);
  const profile = SHELF_PROFILES[placement];
  const text = [
    `${profile.title}: ${PLACEMENT_BENEFIT[placement]}`,
    `ما يعطيه هذا النوع: ${profile.features.join(" ")}`,
    card.prices.length ? `الأسعار المعتمدة في كتالوج سوقك: ${card.prices.join("، ")}.` : card.note ?? "",
    `${profile.differsFrom.difference}`,
    card.note ?? "",
    "السعر يشتري الظهور في هذا الموضع والمدة، ولا يضمن مشاهدات أو نقرات أو مبيعات.",
  ]
    .filter(Boolean)
    .join("\n");
  return { kind: "SHELF", placement, card, text };
}
