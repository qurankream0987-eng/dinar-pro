/**
 * Catalog draft: the merchant's review surface between an extraction and the card engine.
 *
 * A draft is created from an extraction and carries every item's provenance and confidence. The
 * seller approves, edits or drops one item at a time; nothing reaches a buyer's card until the item
 * is APPROVED. Every mutation requires the revision the seller was looking at, so a second tab (or
 * a second person) cannot silently overwrite a review decision.
 */
import { createHash } from "node:crypto";
import type { ExtractedCatalog, ExtractionIssue, ExtractedProduct, FieldProvenance } from "./catalog-parse";

export const CATALOG_DRAFT_STATUSES = ["IN_REVIEW", "APPROVED", "PARTIALLY_APPROVED", "REJECTED"] as const;
export type CatalogDraftStatus = (typeof CATALOG_DRAFT_STATUSES)[number];

export type CatalogDraftItemStatus = "PENDING" | "APPROVED" | "REJECTED";

export type CatalogDraftValue = {
  id: string;
  label: string;
  /** null when the document's value could not be trusted (e.g. a negative difference was refused). */
  deltaMinor: number | null;
  status: CatalogDraftItemStatus;
  issues: ExtractionIssue[];
  provenance: FieldProvenance;
};

export type CatalogDraftGroup = {
  id: string;
  label: string;
  values: CatalogDraftValue[];
  provenance: FieldProvenance;
};

export type CatalogDraftItem = {
  id: string;
  title: string;
  priceMinor: number | null;
  currency: string | null;
  status: CatalogDraftItemStatus;
  confidence: number;
  issues: ExtractionIssue[];
  /** Fields the seller changed, so the card can say what is still the document's own text. */
  edited: (keyof Pick<CatalogDraftItem, "title" | "priceMinor" | "currency">)[];
  groups: CatalogDraftGroup[];
  provenance: { name: FieldProvenance; price: FieldProvenance | null };
};

export type CatalogDraft = {
  id: string;
  documentId: string;
  revision: number;
  status: CatalogDraftStatus;
  currency: string | null;
  items: CatalogDraftItem[];
  warnings: string[];
  source: { kind: "PDF_TEXT" | "OCR"; pages: number; engine: string };
  decidedAt: string | null;
};

const digest = (value: string) => createHash("sha256").update(value).digest("hex").slice(0, 10);
/** Option ids must match the options engine's id rule (letters, digits, dash, underscore, ≤40). */
const optionId = (prefix: "g" | "v", label: string) => `${prefix}_${digest(label)}`;

const groupOf = (product: ExtractedProduct, index: number): CatalogDraftGroup => {
  const group = product.options[index]!;
  return {
    id: optionId("g", `${product.key}|${group.label}`),
    label: group.label,
    provenance: group.provenance,
    values: group.values.map((value) => ({
      id: optionId("v", `${product.key}|${group.label}|${value.label}`),
      label: value.label,
      deltaMinor: value.deltaMinor,
      status: value.issues.length ? "PENDING" : "PENDING",
      issues: value.issues,
      provenance: value.provenance,
    })),
  };
};

/** Creates the review draft for one document. Every item starts PENDING — nothing is pre-approved. */
export function createCatalogDraft(input: {
  id: string;
  documentId: string;
  extraction: ExtractedCatalog;
  source: { kind: "PDF_TEXT" | "OCR"; pages: number; engine: string };
}): CatalogDraft {
  const items: CatalogDraftItem[] = input.extraction.products.map((product) => ({
    id: `it_${digest(product.key)}`,
    title: product.name,
    priceMinor: product.priceMinor,
    currency: product.currency,
    status: "PENDING",
    confidence: product.confidence,
    issues: [...product.issues],
    edited: [],
    groups: product.options.map((_, index) => groupOf(product, index)),
    provenance: product.provenance,
  }));
  if (!items.length) input.extraction.warnings.push("لم يُستخرج أي منتج من المستند — راجع الملف أو أضف المنتجات يدويًا.");
  return {
    id: input.id,
    documentId: input.documentId,
    revision: 1,
    status: "IN_REVIEW",
    currency: input.extraction.currency,
    items,
    warnings: [...input.extraction.warnings],
    source: input.source,
    decidedAt: null,
  };
}

export type ReviewAction =
  | { action: "APPROVE_ITEM"; itemId: string }
  | { action: "REJECT_ITEM"; itemId: string }
  | { action: "RESET_ITEM"; itemId: string }
  | { action: "EDIT_ITEM"; itemId: string; patch: { title?: string; priceMinor?: number | null; currency?: string | null } }
  | { action: "DROP_VALUE"; itemId: string; groupId: string; valueId: string }
  | { action: "APPROVE_ALL" }
  | { action: "REJECT_ALL" };

export type ReviewResult =
  | { ok: true; draft: CatalogDraft; changed: string[] }
  | { ok: false; code: "STALE_REVISION" | "UNKNOWN_ITEM" | "INVALID_PATCH" | "PRICE_REQUIRED" | "VALUE_DELTA_REQUIRED" | "DRAFT_CLOSED"; message: string };

const fail = (code: Exclude<ReviewResult, { ok: true }>["code"], message: string): ReviewResult => ({ ok: false, code, message });

const settle = (draft: CatalogDraft, items: CatalogDraftItem[], changed: string[]): CatalogDraft => {
  const approved = items.filter((item) => item.status === "APPROVED").length;
  const rejected = items.filter((item) => item.status === "REJECTED").length;
  const decided = items.length > 0 && approved + rejected === items.length;
  const status: CatalogDraftStatus = decided ? (approved ? (rejected ? "PARTIALLY_APPROVED" : "APPROVED") : "REJECTED") : "IN_REVIEW";
  return {
    ...draft,
    items,
    revision: draft.revision + 1,
    status,
    decidedAt: decided ? new Date().toISOString() : null,
  };
};

/**
 * Applies one review decision at an explicit revision. An approved item that the seller then edits
 * returns to PENDING: an approval covers the values that were reviewed, never later ones.
 */
export function reviewCatalogDraft(draft: CatalogDraft, input: ReviewAction & { revision: number }): ReviewResult {
  if (input.revision !== draft.revision) {
    return fail("STALE_REVISION", `المراجعة تغيّرت (النسخة ${draft.revision}); أعد تحميل المسودة قبل الحفظ.`);
  }
  const find = (itemId: string) => draft.items.find((item) => item.id === itemId);
  const changed: string[] = [];

  if (input.action === "APPROVE_ALL" || input.action === "REJECT_ALL") {
    const status: CatalogDraftItemStatus = input.action === "APPROVE_ALL" ? "APPROVED" : "REJECTED";
    const items = draft.items.map((item) => {
      if (item.status === status) return item;
      if (status === "APPROVED") {
        if (item.priceMinor === null) return item;
        if (item.groups.some((group) => group.values.some((value) => value.deltaMinor === null))) return item;
      }
      changed.push(item.id);
      return { ...item, status };
    });
    if (!changed.length) return fail("INVALID_PATCH", "لا يوجد بند جاهز للقرار: كل بند يحتاج سعرًا وقيم خيارات صالحة.");
    return { ok: true, draft: settle(draft, items, changed), changed };
  }

  const item = find(input.itemId);
  if (!item) return fail("UNKNOWN_ITEM", "البند غير موجود في هذه المسودة.");

  if (input.action === "EDIT_ITEM") {
    const patch = input.patch;
    const fields = Object.keys(patch) as (keyof typeof patch)[];
    if (!fields.length) return fail("INVALID_PATCH", "لا يوجد تغيير في الطلب.");
    if (patch.title !== undefined && (!patch.title.trim() || patch.title.length > 120)) return fail("INVALID_PATCH", "اسم المنتج مطلوب (حتى 120 حرفًا).");
    if (patch.priceMinor !== undefined && patch.priceMinor !== null && (!Number.isSafeInteger(patch.priceMinor) || patch.priceMinor < 0)) return fail("INVALID_PATCH", "السعر يجب أن يكون عددًا صحيحًا غير سالب بالوحدات الصغرى.");
    if (patch.currency !== undefined && patch.currency !== null && !/^[A-Z]{3}$/.test(patch.currency)) return fail("INVALID_PATCH", "رمز العملة غير صالح.");
    const items = draft.items.map((candidate) => candidate.id === item.id
      ? {
          ...candidate,
          ...(patch.title !== undefined ? { title: patch.title.trim() } : {}),
          ...(patch.priceMinor !== undefined ? { priceMinor: patch.priceMinor } : {}),
          ...(patch.currency !== undefined ? { currency: patch.currency } : {}),
          status: "PENDING" as CatalogDraftItemStatus,
          edited: [...new Set([...candidate.edited, ...fields])] as CatalogDraftItem["edited"],
        }
      : candidate);
    changed.push(item.id);
    return { ok: true, draft: settle(draft, items, changed), changed };
  }

  if (input.action === "DROP_VALUE") {
    const group = item.groups.find((candidate) => candidate.id === input.groupId);
    if (!group) return fail("UNKNOWN_ITEM", "مجموعة الخيارات غير موجودة.");
    const values = group.values.filter((value) => value.id !== input.valueId);
    if (values.length === group.values.length) return fail("UNKNOWN_ITEM", "القيمة غير موجودة.");
    const items = draft.items.map((candidate) => candidate.id === item.id
      ? {
          ...candidate,
          status: "PENDING" as CatalogDraftItemStatus,
          groups: candidate.groups
            .map((candidateGroup) => (candidateGroup.id === group.id ? { ...candidateGroup, values } : candidateGroup))
            .filter((candidateGroup) => candidateGroup.values.length > 0),
        }
      : candidate);
    changed.push(item.id);
    return { ok: true, draft: settle(draft, items, changed), changed };
  }

  if (draft.status !== "IN_REVIEW" && input.action === "RESET_ITEM") {
    return fail("DRAFT_CLOSED", "المسودة مغلقة؛ لا يمكن إعادة فتح بند فيها.");
  }

  const status: CatalogDraftItemStatus =
    input.action === "APPROVE_ITEM" ? "APPROVED" : input.action === "REJECT_ITEM" ? "REJECTED" : "PENDING";
  if (status === "APPROVED") {
    if (item.priceMinor === null) return fail("PRICE_REQUIRED", "لا يمكن اعتماد بند بلا سعر مقروء — أدخل السعر يدويًا أولًا.");
    const badValue = item.groups.flatMap((group) => group.values).find((value) => value.deltaMinor === null);
    if (badValue) return fail("VALUE_DELTA_REQUIRED", `القيمة «${badValue.label}» بلا فرق سعر صالح — احذفها قبل الاعتماد.`);
  }
  const items = draft.items.map((candidate) => (candidate.id === item.id ? { ...candidate, status } : candidate));
  changed.push(item.id);
  return { ok: true, draft: settle(draft, items, changed), changed };
}

/** What the merchant sees: per-item readiness, not just a count. */
export function draftSummary(draft: CatalogDraft) {
  return {
    revision: draft.revision,
    status: draft.status,
    total: draft.items.length,
    approved: draft.items.filter((item) => item.status === "APPROVED").length,
    rejected: draft.items.filter((item) => item.status === "REJECTED").length,
    pending: draft.items.filter((item) => item.status === "PENDING").length,
    withoutPrice: draft.items.filter((item) => item.priceMinor === null && item.status !== "REJECTED").length,
    withIssues: draft.items.filter((item) => item.issues.length > 0).length,
    meanConfidence: draft.items.length
      ? Math.round((draft.items.reduce((sum, item) => sum + item.confidence, 0) / draft.items.length) * 1000) / 1000
      : 0,
  };
}
