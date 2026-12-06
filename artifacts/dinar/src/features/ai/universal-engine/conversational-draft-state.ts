import {
  entityLabelFor,
  UniversalCardSpecSchema,
  type UniversalCardSpec,
  type UniversalEntityType,
  type UniversalSection,
} from "./universal-card-schema";
import { classifyOfferPricing, isOfferExpired } from "./offer-integrity";
import { resolveCardCapabilityEntitlement, type CardEntitlementPolicyInput } from "./entitlements";

/**
 * Deterministic Conversational Card Creation & Editing Lifecycle (Sections 4, 5 & 8).
 *
 * - Every edit returns a new validated `UniversalCardSpec` without losing unrelated fields.
 * - Publication validation checks images, public contact authorization, prices, expiry,
 *   quantities, and entitlement boundaries before allowing confirmation.
 * - Never marks a draft as `PUBLISHED` without explicit server confirmation (`APPLY_BACKEND_RESULT`).
 */

export type DraftPatch =
  | { type: "SET_TITLE"; title: string }
  | { type: "SET_DESCRIPTION"; description: string }
  | { type: "ADD_SERVICE"; id: string; name: string; priceLabel?: string; note?: string }
  | { type: "REMOVE_SERVICE"; id: string }
  | { type: "ADD_SKILL"; skill: string }
  | { type: "REMOVE_SKILL"; skill: string }
  | { type: "ADD_MENU_ITEM"; id: string; name: string; priceLabel?: string; servings?: string; description?: string }
  | { type: "REMOVE_MENU_ITEM"; id: string }
  | { type: "SET_PRICING_MODEL"; model: "FIXED" | "NEGOTIABLE" | "QUOTE_REQUIRED" | "PROJECT_BASED" | "HOURLY" }
  | {
      type: "SET_OFFER_PRICING";
      currentPriceMinor: number;
      originalPriceMinor?: number | null;
      currency?: string;
      minorUnitScale?: number;
      referencePriceVerified?: boolean;
      policyAllowsDiscount?: boolean;
      minOrderQuantity?: number | null;
      quantityLimit?: number | null;
      isWholesale?: boolean;
      unitLabel?: string;
    }
  | { type: "REMOVE_QUANTITY_LIMIT" }
  | { type: "ADD_OFFER_CONDITION"; condition: string }
  | { type: "REMOVE_OFFER_CONDITION"; condition: string }
  | { type: "ADD_BUNDLE_EXTRA"; extra: string }
  | { type: "SET_EXPIRY"; expiresAt: string | undefined }
  | { type: "SET_LOCATION_HOURS"; city?: string; area?: string; workingHours?: string }
  | { type: "SET_MEDIA"; media: UniversalCardSpec["media"] }
  | { type: "SET_CONTACT_AUTHORIZED"; authorized: boolean; channels?: string[] }
  | { type: "ENTER_PREVIEW" }
  | { type: "REQUEST_CONFIRMATION" }
  | { type: "APPLY_BACKEND_RESULT"; status: "PUBLISHED" | "REJECTED"; notice?: string };

export interface DraftValidationOptions {
  requireImage?: boolean;
  requireContactAuthorization?: boolean;
  authorizedToPublish?: boolean;
  entitlementPolicy?: CardEntitlementPolicyInput;
  nowMs?: number;
}

export function createUniversalDraft(input: {
  id: string;
  entityType: UniversalEntityType;
  title: string;
  description?: string;
  specialty?: string;
  cuisine?: string;
  currency?: string;
  minorUnitScale?: number;
}): UniversalCardSpec {
  const labels = entityLabelFor(input.entityType);
  const sections: UniversalSection[] = [];
  if (input.entityType === "DOCTOR" || input.entityType === "CLINIC" || input.entityType === "SERVICE") {
    sections.push({
      kind: "SPECIALTY_SERVICES",
      label: "الخدمات والتخصص",
      ...(input.specialty ? { specialty: input.specialty } : {}),
      items: [],
    });
  } else if (input.entityType === "FREELANCER" || input.entityType === "PROFESSIONAL") {
    sections.push({
      kind: "SKILLS_PORTFOLIO",
      label: "المهارات والأعمال",
      skills: [],
      portfolioItems: [],
    });
  } else if (input.entityType === "RESTAURANT") {
    sections.push({
      kind: "MENU_ITEMS",
      label: "قائمة الطعام",
      ...(input.cuisine ? { cuisine: input.cuisine } : {}),
      items: [],
    });
  }

  return UniversalCardSpecSchema.parse({
    schemaVersion: 1,
    id: input.id,
    entityType: input.entityType,
    entityLabelAr: labels.ar,
    entityLabelEn: labels.en,
    purpose: input.entityType === "OFFER" || input.entityType === "WHOLESALE_OFFER" ? "OFFER" : "DRAFT",
    publicationStatus: "DRAFT",
    title: input.title,
    ...(input.description ? { description: input.description } : {}),
    media: [],
    sections,
    actions: [
      { id: "edit", kind: "EDIT_DRAFT", label: "تعديل المسودة", emphasis: "SECONDARY", supported: true, command: "أبي أعدل المسودة" },
      { id: "preview", kind: "TOGGLE_PREVIEW", label: "معاينة", emphasis: "GHOST", supported: true },
      { id: "cancel", kind: "CANCEL_DRAFT", label: "إلغاء المسودة", emphasis: "GHOST", supported: true, command: "إلغاء المسودة" },
    ],
    state: "READY",
  });
}

export function validateDraftForPublication(
  card: UniversalCardSpec,
  options: DraftValidationOptions = {},
): { valid: boolean; blockers: string[] } {
  const blockers: string[] = [];
  const nowMs = options.nowMs ?? Date.now();
  const isOffer = card.entityType === "OFFER" || card.entityType === "WHOLESALE_OFFER";

  if (options.authorizedToPublish === false) {
    blockers.push("ليست لديك صلاحية نشر هذه البطاقة.");
  }

  if (isOffer && options.entitlementPolicy) {
    const cap = card.entityType === "WHOLESALE_OFFER" ? "WHOLESALE_OFFER_CREATE" : "OFFER_CREATE";
    const decision = resolveCardCapabilityEntitlement(cap, options.entitlementPolicy);
    if (!decision.allowed) {
      blockers.push(decision.reasonAr ?? "نشر العروض يتطلب صلاحية باقة مؤهلة.");
    }
  }

  if (!card.title.trim() || card.title.trim().length < 2) {
    blockers.push("العنوان مطلوب قبل النشر.");
  }

  if (options.requireImage && card.media.length === 0) {
    blockers.push("يلزم رفع صورة صالحة واحدة على الأقل قبل النشر.");
  }

  const contactSection = card.sections.find((s) => s.kind === "CONTACT_PUBLIC");
  if (options.requireContactAuthorization && (!contactSection || !contactSection.authorized)) {
    blockers.push("يلزم تفويض وسيلة التواصل العامة قبل النشر.");
  }

  if (card.pricing) {
    if (card.pricing.currentPriceMinor !== undefined && card.pricing.currentPriceMinor <= 0) {
      blockers.push("السعر غير صالح.");
    }
    if (card.pricing.quantityLimit !== undefined && card.pricing.quantityLimit < 1) {
      blockers.push("حد الكمية غير صالح.");
    }
    if (card.pricing.minOrderQuantity !== undefined && card.pricing.minOrderQuantity < 1) {
      blockers.push("الحد الأدنى للكمية غير صالح.");
    }
    if (card.pricing.classification === "VERIFIED_DISCOUNT" && !card.pricing.referencePriceVerified) {
      blockers.push("لا يمكن عرض خصم موثق دون التحقق من السعر المرجعي.");
    }
  }

  if (card.offerMeta?.expired || isOfferExpired(card.offerMeta?.expiresAt, nowMs)) {
    blockers.push("العرض منتهي الصلاحية؛ حدّث تاريخ الانتهاء قبل النشر.");
  }

  return { valid: blockers.length === 0, blockers };
}

export function applyConversationalDraftPatch(
  card: UniversalCardSpec,
  patch: DraftPatch,
  validationOptions?: DraftValidationOptions,
): UniversalCardSpec {
  const next: UniversalCardSpec = structuredClone(card);

  switch (patch.type) {
    case "SET_TITLE":
      next.title = patch.title.trim().slice(0, 180) || next.title;
      break;
    case "SET_DESCRIPTION":
      next.description = patch.description.trim().slice(0, 1200);
      break;
    case "ADD_SERVICE": {
      let sec = next.sections.find((s) => s.kind === "SPECIALTY_SERVICES");
      if (!sec) {
        sec = { kind: "SPECIALTY_SERVICES", label: "الخدمات", items: [] };
        next.sections.push(sec);
      }
      if (sec.kind === "SPECIALTY_SERVICES" && !sec.items.some((i) => i.id === patch.id)) {
        sec.items.push({
          id: patch.id,
          name: patch.name,
          ...(patch.priceLabel ? { priceLabel: patch.priceLabel } : {}),
          ...(patch.note ? { note: patch.note } : {}),
        });
      }
      break;
    }
    case "REMOVE_SERVICE":
      for (const sec of next.sections) {
        if (sec.kind === "SPECIALTY_SERVICES") {
          sec.items = sec.items.filter((i) => i.id !== patch.id);
        }
      }
      break;
    case "ADD_SKILL": {
      let sec = next.sections.find((s) => s.kind === "SKILLS_PORTFOLIO");
      if (!sec) {
        sec = { kind: "SKILLS_PORTFOLIO", label: "المهارات والأعمال", skills: [], portfolioItems: [] };
        next.sections.push(sec);
      }
      if (sec.kind === "SKILLS_PORTFOLIO" && !sec.skills.includes(patch.skill)) {
        sec.skills.push(patch.skill);
      }
      break;
    }
    case "REMOVE_SKILL":
      for (const sec of next.sections) {
        if (sec.kind === "SKILLS_PORTFOLIO") {
          sec.skills = sec.skills.filter((s) => s !== patch.skill);
        }
      }
      break;
    case "ADD_MENU_ITEM": {
      let sec = next.sections.find((s) => s.kind === "MENU_ITEMS");
      if (!sec) {
        sec = { kind: "MENU_ITEMS", label: "قائمة الطعام", items: [] };
        next.sections.push(sec);
      }
      if (sec.kind === "MENU_ITEMS" && !sec.items.some((i) => i.id === patch.id)) {
        sec.items.push({
          id: patch.id,
          name: patch.name,
          ...(patch.priceLabel ? { priceLabel: patch.priceLabel } : {}),
          ...(patch.servings ? { servings: patch.servings } : {}),
          ...(patch.description ? { description: patch.description } : {}),
        });
      }
      break;
    }
    case "REMOVE_MENU_ITEM":
      for (const sec of next.sections) {
        if (sec.kind === "MENU_ITEMS") {
          sec.items = sec.items.filter((i) => i.id !== patch.id);
        }
      }
      break;
    case "SET_PRICING_MODEL": {
      const classified = classifyOfferPricing({ pricingModel: patch.model });
      next.pricing = classified.pricing;
      break;
    }
    case "SET_OFFER_PRICING": {
      const classified = classifyOfferPricing({
        currentPriceMinor: patch.currentPriceMinor,
        originalPriceMinor: patch.originalPriceMinor ?? next.pricing?.originalPriceMinor,
        currency: patch.currency ?? next.pricing?.currency,
        minorUnitScale: patch.minorUnitScale ?? next.pricing?.minorUnitScale ?? 2,
        referencePriceVerified: patch.referencePriceVerified ?? next.pricing?.referencePriceVerified,
        policyAllowsDiscount: patch.policyAllowsDiscount,
        minOrderQuantity: patch.minOrderQuantity ?? next.pricing?.minOrderQuantity,
        quantityLimit: patch.quantityLimit === undefined ? next.pricing?.quantityLimit : patch.quantityLimit,
        isWholesale: patch.isWholesale ?? next.entityType === "WHOLESALE_OFFER",
        bundleExtras: next.offerMeta?.bundleExtras,
        unitLabel: patch.unitLabel ?? next.pricing?.unitLabel,
        expiresAt: next.offerMeta?.expiresAt,
        nowMs: validationOptions?.nowMs,
      });
      next.pricing = classified.pricing;
      if (classified.pricing.classification === "WHOLESALE_PRICE" && classified.pricing.minOrderQuantity) {
        next.sections = next.sections.filter((s) => s.kind !== "WHOLESALE_TIERS");
        next.sections.push({
          kind: "WHOLESALE_TIERS",
          label: "شروط تسعير الجملة",
          minOrderQuantity: classified.pricing.minOrderQuantity,
          unitPriceLabel: classified.pricing.displayLabel,
          conditions: next.offerMeta?.conditions ?? [],
        });
      }
      break;
    }
    case "REMOVE_QUANTITY_LIMIT":
      if (next.pricing) {
        delete next.pricing.quantityLimit;
      }
      for (const sec of next.sections) {
        if (sec.kind === "OFFER_TERMS") {
          delete sec.quantityLimitLabel;
        }
      }
      break;
    case "ADD_OFFER_CONDITION": {
      next.offerMeta = {
        expired: next.offerMeta?.expired ?? false,
        conditions: [...(next.offerMeta?.conditions ?? []), patch.condition],
        bundleExtras: next.offerMeta?.bundleExtras ?? [],
        ...(next.offerMeta?.startsAt ? { startsAt: next.offerMeta.startsAt } : {}),
        ...(next.offerMeta?.expiresAt ? { expiresAt: next.offerMeta.expiresAt } : {}),
      };
      let sec = next.sections.find((s) => s.kind === "OFFER_TERMS");
      if (!sec) {
        sec = { kind: "OFFER_TERMS", label: "شروط العرض", conditions: [], bundleExtras: next.offerMeta.bundleExtras };
        next.sections.push(sec);
      }
      if (sec.kind === "OFFER_TERMS") {
        sec.conditions = [...next.offerMeta.conditions];
      }
      break;
    }
    case "REMOVE_OFFER_CONDITION":
      if (next.offerMeta) {
        next.offerMeta.conditions = next.offerMeta.conditions.filter((c) => c !== patch.condition);
      }
      for (const sec of next.sections) {
        if (sec.kind === "OFFER_TERMS") {
          sec.conditions = sec.conditions.filter((c) => c !== patch.condition);
        }
      }
      break;
    case "ADD_BUNDLE_EXTRA": {
      next.offerMeta = {
        expired: next.offerMeta?.expired ?? false,
        conditions: next.offerMeta?.conditions ?? [],
        bundleExtras: [...(next.offerMeta?.bundleExtras ?? []), patch.extra],
        ...(next.offerMeta?.startsAt ? { startsAt: next.offerMeta.startsAt } : {}),
        ...(next.offerMeta?.expiresAt ? { expiresAt: next.offerMeta.expiresAt } : {}),
      };
      let sec = next.sections.find((s) => s.kind === "OFFER_TERMS");
      if (!sec) {
        sec = { kind: "OFFER_TERMS", label: "شروط العرض والإضافات", conditions: next.offerMeta.conditions, bundleExtras: [] };
        next.sections.push(sec);
      }
      if (sec.kind === "OFFER_TERMS") {
        sec.bundleExtras = [...next.offerMeta.bundleExtras];
      }
      break;
    }
    case "SET_EXPIRY": {
      const expired = isOfferExpired(patch.expiresAt, validationOptions?.nowMs);
      next.offerMeta = {
        expired,
        conditions: next.offerMeta?.conditions ?? [],
        bundleExtras: next.offerMeta?.bundleExtras ?? [],
        ...(patch.expiresAt ? { expiresAt: patch.expiresAt } : {}),
      };
      break;
    }
    case "SET_LOCATION_HOURS": {
      let sec = next.sections.find((s) => s.kind === "HOURS_LOCATION");
      if (!sec) {
        sec = { kind: "HOURS_LOCATION", label: "الموقع وساعات العمل" };
        next.sections.push(sec);
      }
      if (sec.kind === "HOURS_LOCATION") {
        if (patch.city !== undefined) sec.city = patch.city;
        if (patch.area !== undefined) sec.area = patch.area;
        if (patch.workingHours !== undefined) sec.workingHours = patch.workingHours;
      }
      break;
    }
    case "SET_MEDIA":
      next.media = patch.media;
      break;
    case "SET_CONTACT_AUTHORIZED": {
      next.sections = next.sections.filter((s) => s.kind !== "CONTACT_PUBLIC");
      next.sections.push({
        kind: "CONTACT_PUBLIC",
        label: "التواصل العام",
        authorized: patch.authorized,
        channels: patch.channels ?? [],
      });
      break;
    }
    case "ENTER_PREVIEW":
      next.purpose = "PREVIEW";
      next.publicationStatus = "READY_FOR_PREVIEW";
      break;
    case "REQUEST_CONFIRMATION": {
      const check = validateDraftForPublication(next, validationOptions);
      next.validation = {
        validForPublication: check.valid,
        blockers: check.blockers,
        requiresImage: Boolean(validationOptions?.requireImage),
        requiresContactAuthorization: Boolean(validationOptions?.requireContactAuthorization),
      };
      next.publicationStatus = check.valid ? "AWAITING_CONFIRMATION" : "NEEDS_INFO";
      break;
    }
    case "APPLY_BACKEND_RESULT":
      next.publicationStatus = patch.status;
      if (patch.notice) next.notice = patch.notice;
      if (patch.status === "PUBLISHED") {
        next.purpose = next.entityType === "OFFER" || next.entityType === "WHOLESALE_OFFER" ? "OFFER" : "DETAIL";
      }
      break;
  }

  return UniversalCardSpecSchema.parse(next);
}

/** Builds a clean Arabic conversational utterance to send edits back to the authoritative server. */
export function buildDraftEditUtterance(action: "EDIT" | "PREVIEW" | "PUBLISH" | "CANCEL", detail?: string): string {
  switch (action) {
    case "EDIT":
      return detail?.trim() ? detail.trim() : "أبي أعدل المسودة";
    case "PREVIEW":
      return "اعرض المعاينة";
    case "PUBLISH":
      return "انشر الإعلان";
    case "CANCEL":
      return "إلغاء المسودة";
  }
}
