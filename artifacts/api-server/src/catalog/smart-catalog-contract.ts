/**
 * Smart Catalog Data Contract — what the catalog hands to the existing Smart Card Engine.
 *
 * The contract is a read-only projection of an APPROVED draft. It deliberately reuses the option
 * shapes the engine already prices (`ListingOptions` in @workspace/api-zod/product-options): the
 * card engine is the only card builder, and the catalog never renders a card of its own.
 *
 * Version 1 (additive-only). Consumers must reject an item whose `source.source` is not recorded.
 */
import type { ListingOptionGroup, ListingOptions } from "@workspace/api-zod/product-options";
import { MAX_OPTION_DELTA_MINOR, MAX_OPTION_VALUES } from "@workspace/api-zod/product-options";
import type { CatalogDraft, CatalogDraftItem } from "./catalog-draft";

export const SMART_CATALOG_CONTRACT = "dinar.smart-catalog" as const;
export const SMART_CATALOG_VERSION = 1 as const;

export type SmartCatalogValue = { id: string; label: string; deltaMinor: number; available: true };
export type SmartCatalogGroup = {
  id: string;
  kind: ListingOptionGroup["kind"];
  label: string;
  selection: "SINGLE" | "MULTI";
  required: false;
  values: SmartCatalogValue[];
};
export type SmartCatalogItem = {
  id: string;
  title: string;
  priceMinor: number;
  currency: string;
  options: SmartCatalogGroup[];
  confidence: number;
  source: {
    documentId: string;
    kind: "PDF_TEXT" | "OCR";
    engine: string;
    page: number;
    lineIndex: number;
    /** True when the seller changed the title or price the document supplied. */
    edited: boolean;
  };
};
export type SmartCatalogContract = {
  contract: typeof SMART_CATALOG_CONTRACT;
  version: typeof SMART_CATALOG_VERSION;
  generatedAt: string;
  currency: string;
  items: SmartCatalogItem[];
};

const KIND_HINTS: [RegExp, ListingOptionGroup["kind"]][] = [
  [/حجم|size|قياس/i, "SIZE"],
  [/لون|color|colour/i, "COLOR"],
  [/إضاف|اضاف|add|extra|topping/i, "ADDON"],
  [/سعة|capacity/i, "CAPACITY"],
  [/مادة|material|خامة/i, "MATERIAL"],
  [/قياس|dimension|مقاس/i, "DIMENSION"],
  [/نوع|variant|صنف|حجم العبوة/i, "VARIANT"],
];

const kindOf = (label: string): ListingOptionGroup["kind"] =>
  // The integrated options engine (1B) has no CUSTOM kind; an unrecognised axis keeps its own label
  // and is filed as a VARIANT, the engine's generic choose-one axis.
  KIND_HINTS.find(([pattern]) => pattern.test(label))?.[1] ?? "VARIANT";

/**
 * Converts approved items into the engine's own option shape. Everything the engine refuses is
 * refused here too (non-negative differences, value caps, unique ids) — the catalog never smuggles
 * a value past the options engine.
 */
export function toListingOptions(item: CatalogDraftItem): ListingOptions | undefined {
  const groups: ListingOptionGroup[] = [];
  for (const group of item.groups) {
    const values = group.values
      .filter((value) => value.deltaMinor !== null && value.deltaMinor >= 0 && value.deltaMinor <= MAX_OPTION_DELTA_MINOR)
      .slice(0, MAX_OPTION_VALUES)
      .map((value) => ({ id: value.id, label: value.label.slice(0, 60), deltaMinor: value.deltaMinor as number, available: true as const }));
    if (!values.length) continue;
    const kind = kindOf(group.label);
    // A price list states alternative values for one axis (choose one) unless it says "add-ons".
    const selection: "SINGLE" | "MULTI" = kind === "ADDON" ? "MULTI" : "SINGLE";
    groups.push({
      id: group.id,
      kind,
      label: group.label.slice(0, 40),
      selection,
      required: false,
      min: 0,
      max: selection === "SINGLE" ? 1 : Math.min(values.length, MAX_OPTION_VALUES),
      values,
    });
  }
  if (!groups.length) return undefined;
  return { version: 1, groups: groups.slice(0, 8) };
}

export type ContractResult =
  | { ok: true; contract: SmartCatalogContract }
  | { ok: false; code: "NOTHING_APPROVED" | "ITEM_NOT_APPROVED" | "PRICE_MISSING"; message: string; itemIds: string[] };

/** Projects a draft; refuses unless every included item is APPROVED and priced. */
export function toSmartCatalogContract(draft: CatalogDraft, now = new Date()): ContractResult {
  const approved = draft.items.filter((item) => item.status === "APPROVED");
  if (!approved.length) return { ok: false, code: "NOTHING_APPROVED", message: "لا يوجد بند معتمد بعد.", itemIds: [] };
  const unpriced = approved.filter((item) => item.priceMinor === null).map((item) => item.id);
  if (unpriced.length) return { ok: false, code: "PRICE_MISSING", message: "بند معتمد بلا سعر.", itemIds: unpriced };
  const contract: SmartCatalogContract = {
    contract: SMART_CATALOG_CONTRACT,
    version: SMART_CATALOG_VERSION,
    generatedAt: now.toISOString(),
    currency: draft.currency ?? approved[0]!.currency ?? "",
    items: approved.map((item) => ({
      id: item.id,
      title: item.title,
      priceMinor: item.priceMinor as number,
      currency: item.currency ?? draft.currency ?? "",
      options: (toListingOptions(item)?.groups ?? []).map((group) => ({
        id: group.id,
        kind: group.kind,
        label: group.label,
        selection: group.selection,
        required: false,
        values: group.values.map((value) => ({ id: value.id, label: value.label, deltaMinor: value.deltaMinor, available: true as const })),
      })),
      confidence: item.confidence,
      source: {
        documentId: draft.documentId,
        kind: draft.source.kind,
        engine: draft.source.engine,
        page: item.provenance.name.page,
        lineIndex: item.provenance.name.lineIndex,
        edited: item.edited.length > 0,
      },
    })),
  };
  return { ok: true, contract };
}

/** The contract as the card engine's own payload for one item (price + options together). */
export function cardPayloadOf(contract: SmartCatalogContract, itemId: string) {
  const item = contract.items.find((candidate) => candidate.id === itemId);
  if (!item) return undefined;
  const options = item.options.length
    ? { version: 1 as const, groups: item.options.map((group) => ({ ...group, min: 0, max: group.selection === "SINGLE" ? 1 : group.values.length })) }
    : undefined;
  return { title: item.title, unitPriceMinor: item.priceMinor, currency: item.currency, options };
}
