import { z } from "zod";

/**
 * Universal Smart Card Engine — Extensible Validated Schema.
 *
 * Designed as ONE unified, extensible card contract across all JassimAI entity types
 * (Product, Store, Restaurant, Doctor, Clinic, Professional, Freelancer, Company,
 * Service, Course, Property, Vehicle, Offer, Wholesale Offer, and future custom types).
 *
 * Strict invariants:
 * - No unsafe HTML, no executable scripts, no payment/checkout/ads actions.
 * - Never invents prices, stock, verification, or discounts.
 * - Publication status is explicit and server-authoritative.
 */

export const KNOWN_ENTITY_TYPES = [
  "PRODUCT",
  "STORE",
  "RESTAURANT",
  "DOCTOR",
  "CLINIC",
  "PROFESSIONAL",
  "FREELANCER",
  "COMPANY",
  "SERVICE",
  "COURSE",
  "PROPERTY",
  "VEHICLE",
  "OFFER",
  "WHOLESALE_OFFER",
] as const;

export type KnownEntityType = (typeof KNOWN_ENTITY_TYPES)[number];
/** Open extensible entity type: known types plus any future uppercase identifier. */
export type UniversalEntityType = KnownEntityType | (string & {});

export const EntityTypeSchema = z
  .string()
  .min(2)
  .max(48)
  .regex(/^[A-Z][A-Z0-9_]{1,47}$/, "Entity type must be uppercase identifier");

export const CardPurposeSchema = z.enum([
  "DISCOVERY",
  "DETAIL",
  "DRAFT",
  "PREVIEW",
  "OFFER",
  "COMPARISON",
]);
export type CardPurpose = z.infer<typeof CardPurposeSchema>;

export const PublicationStatusSchema = z.enum([
  "DRAFT",
  "NEEDS_INFO",
  "READY_FOR_PREVIEW",
  "AWAITING_CONFIRMATION",
  "PUBLISHED",
  "REJECTED",
  "UNAVAILABLE",
]);
export type PublicationStatus = z.infer<typeof PublicationStatusSchema>;

export const PricingClassificationSchema = z.enum([
  "VERIFIED_DISCOUNT",
  "UNVERIFIED_PROMO_PRICE",
  "LOW_PRICE",
  "BUNDLE_OFFER",
  "WHOLESALE_PRICE",
  "FIXED",
  "NEGOTIABLE",
  "QUOTE_REQUIRED",
  "PROJECT_BASED",
  "HOURLY",
]);
export type PricingClassification = z.infer<typeof PricingClassificationSchema>;

export const UniversalMediaSchema = z
  .object({
    url: z.string().min(1).max(1000).regex(/^(?:https:\/\/|\/)[^\s"'<>]+$/),
    alt: z.string().min(1).max(200),
    illustrative: z.boolean().optional(),
  })
  .strict();
export type UniversalMedia = z.infer<typeof UniversalMediaSchema>;

export const UniversalPricingSchema = z
  .object({
    classification: PricingClassificationSchema,
    displayLabel: z.string().min(1).max(80),
    currentPriceMinor: z.number().int().nonnegative().optional(),
    originalPriceMinor: z.number().int().positive().optional(),
    originalPriceLabel: z.string().min(1).max(80).optional(),
    currency: z.string().regex(/^[A-Z]{3}$/).optional(),
    minorUnitScale: z.number().int().min(0).max(3).optional(),
    /** True ONLY when original/reference price is backed by verified market/policy evidence. */
    referencePriceVerified: z.boolean().default(false),
    /** Integer discount percentage — present ONLY when referencePriceVerified is true and price dropped. */
    verifiedDiscountPercent: z.number().int().min(1).max(99).optional(),
    unitLabel: z.string().max(40).optional(),
    minOrderQuantity: z.number().int().positive().optional(),
    /** Total for the minimum order, computed by the server only (never in the browser). */
    serverTotalMinor: z.number().int().nonnegative().optional(),
    quantityLimit: z.number().int().positive().optional(),
    note: z.string().max(200).optional(),
  })
  .strict();
export type UniversalPricing = z.infer<typeof UniversalPricingSchema>;

export const UniversalOfferMetaSchema = z
  .object({
    startsAt: z.string().max(40).optional(),
    expiresAt: z.string().max(40).optional(),
    expired: z.boolean().default(false),
    conditions: z.array(z.string().min(1).max(160)).max(12).default([]),
    bundleExtras: z.array(z.string().min(1).max(160)).max(8).default([]),
    targetAudience: z.string().max(120).optional(),
  })
  .strict();
export type UniversalOfferMeta = z.infer<typeof UniversalOfferMetaSchema>;

export const UniversalSectionSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("SPECIALTY_SERVICES"),
      label: z.string().min(1).max(80),
      specialty: z.string().max(120).optional(),
      items: z
        .array(
          z
            .object({
              id: z.string().min(1).max(80),
              name: z.string().min(1).max(120),
              priceLabel: z.string().max(60).optional(),
              note: z.string().max(160).optional(),
            })
            .strict(),
        )
        .max(24),
    })
    .strict(),
  z
    .object({
      kind: z.literal("SKILLS_PORTFOLIO"),
      label: z.string().min(1).max(80),
      skills: z.array(z.string().min(1).max(60)).max(20).default([]),
      experience: z.string().max(160).optional(),
      portfolioItems: z
        .array(
          z
            .object({
              id: z.string().min(1).max(80),
              title: z.string().min(1).max(120),
              summary: z.string().max(200).optional(),
            })
            .strict(),
        )
        .max(12)
        .default([]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("MENU_ITEMS"),
      label: z.string().min(1).max(80),
      cuisine: z.string().max(80).optional(),
      items: z
        .array(
          z
            .object({
              id: z.string().min(1).max(80),
              name: z.string().min(1).max(120),
              description: z.string().max(200).optional(),
              priceLabel: z.string().max(60).optional(),
              servings: z.string().max(60).optional(),
            })
            .strict(),
        )
        .max(30),
    })
    .strict(),
  z
    .object({
      kind: z.literal("SPECS"),
      label: z.string().min(1).max(80),
      rows: z
        .array(
          z
            .object({
              key: z.string().min(1).max(80),
              label: z.string().min(1).max(80),
              value: z.string().min(1).max(200),
              source: z.string().max(40).optional(),
              needsConfirmation: z.boolean().optional(),
            })
            .strict(),
        )
        .max(24),
    })
    .strict(),
  z
    .object({
      kind: z.literal("HOURS_LOCATION"),
      label: z.string().min(1).max(80),
      city: z.string().max(100).optional(),
      area: z.string().max(100).optional(),
      workingHours: z.string().max(160).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("OFFER_TERMS"),
      label: z.string().min(1).max(80),
      conditions: z.array(z.string().min(1).max(160)).max(12).default([]),
      bundleExtras: z.array(z.string().min(1).max(160)).max(8).default([]),
      validityLabel: z.string().max(120).optional(),
      quantityLimitLabel: z.string().max(80).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("WHOLESALE_TIERS"),
      label: z.string().min(1).max(80),
      minOrderQuantity: z.number().int().positive(),
      unitPriceLabel: z.string().min(1).max(60),
      minimumTotalLabel: z.string().max(80).optional(),
      conditions: z.array(z.string().min(1).max(160)).max(8).default([]),
    })
    .strict(),
  z
    .object({
      kind: z.literal("AVAILABILITY"),
      status: z.enum(["AVAILABLE", "LIMITED", "OUT_OF_STOCK", "UNVERIFIED"]),
      label: z.string().min(1).max(120),
    })
    .strict(),
  z
    .object({
      kind: z.literal("CONTACT_PUBLIC"),
      label: z.string().min(1).max(80),
      authorized: z.boolean(),
      channels: z.array(z.string().min(1).max(120)).max(6).default([]),
      note: z.string().max(200).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("MISSING_FIELDS"),
      label: z.string().min(1).max(80),
      fields: z
        .array(
          z
            .object({
              field: z.string().min(1).max(80),
              label: z.string().min(1).max(120),
            })
            .strict(),
        )
        .max(16),
    })
    .strict(),
]);
export type UniversalSection = z.infer<typeof UniversalSectionSchema>;

/** Strictly allowlisted interaction kinds — zero payment/checkout/ad actions. */
export const UniversalActionKindSchema = z.enum([
  "VIEW_DETAILS",
  "CONTACT_PROVIDER",
  "COMPARE",
  "SELECT_OPTION",
  "SAVE",
  "EDIT_DRAFT",
  "TOGGLE_PREVIEW",
  "CONFIRM_PUBLISH",
  "CANCEL_DRAFT",
  "SEARCH_RELATED",
]);
export type UniversalActionKind = z.infer<typeof UniversalActionKindSchema>;

export const UniversalCardActionSchema = z
  .object({
    id: z.string().min(1).max(80),
    kind: UniversalActionKindSchema,
    label: z.string().min(1).max(80),
    emphasis: z.enum(["PRIMARY", "SECONDARY", "GHOST", "DANGER"]).default("SECONDARY"),
    /** True only when genuinely backed by server permissions & capability. */
    supported: z.boolean(),
    /** Exact conversational utterance sent via onSend when triggered. */
    command: z.string().max(200).optional(),
    unavailableReason: z.string().max(160).optional(),
    testId: z.string().max(80).optional(),
  })
  .strict();
export type UniversalCardAction = z.infer<typeof UniversalCardActionSchema>;

export const UniversalCardValidationSchema = z
  .object({
    validForPublication: z.boolean(),
    blockers: z.array(z.string().min(1).max(200)).max(12).default([]),
    requiresImage: z.boolean().default(false),
    requiresContactAuthorization: z.boolean().default(false),
  })
  .strict();
export type UniversalCardValidation = z.infer<typeof UniversalCardValidationSchema>;

export const UniversalCardSpecSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: z.string().min(1).max(120),
    entityType: EntityTypeSchema,
    entityLabelAr: z.string().min(1).max(80),
    entityLabelEn: z.string().min(1).max(80).optional(),
    purpose: CardPurposeSchema,
    publicationStatus: PublicationStatusSchema,
    title: z.string().min(1).max(180),
    subtitle: z.string().max(240).optional(),
    description: z.string().max(1200).optional(),
    sellerName: z.string().max(120).optional(),
    sellerVerified: z.boolean().optional(),
    media: z.array(UniversalMediaSchema).max(12).default([]),
    pricing: UniversalPricingSchema.optional(),
    offerMeta: UniversalOfferMetaSchema.optional(),
    sections: z.array(UniversalSectionSchema).max(16).default([]),
    actions: z.array(UniversalCardActionSchema).max(8).default([]),
    validation: UniversalCardValidationSchema.optional(),
    notice: z.string().max(300).optional(),
    sourceNote: z.string().max(200).optional(),
    state: z.enum(["READY", "LOADING", "ERROR", "EMPTY", "UNAVAILABLE"]).default("READY"),
  })
  .strict();
export type UniversalCardSpec = z.infer<typeof UniversalCardSpecSchema>;

/** Safe parser: never throws on malformed or partial data; returns null if invalid. */
export function parseUniversalCardSpec(raw: unknown): UniversalCardSpec | null {
  const parsed = UniversalCardSpecSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export const ENTITY_LABELS: Record<KnownEntityType, { ar: string; en: string }> = {
  PRODUCT: { ar: "منتج", en: "Product" },
  STORE: { ar: "متجر", en: "Store" },
  RESTAURANT: { ar: "مطعم", en: "Restaurant" },
  DOCTOR: { ar: "طبيب", en: "Doctor" },
  CLINIC: { ar: "عيادة", en: "Clinic" },
  PROFESSIONAL: { ar: "بطاقة مهنية", en: "Professional" },
  FREELANCER: { ar: "مستقل", en: "Freelancer" },
  COMPANY: { ar: "شركة", en: "Company" },
  SERVICE: { ar: "خدمة", en: "Service" },
  COURSE: { ar: "دورة تدريبية", en: "Course" },
  PROPERTY: { ar: "عقار", en: "Property" },
  VEHICLE: { ar: "مركبة", en: "Vehicle" },
  OFFER: { ar: "عرض خاص", en: "Offer" },
  WHOLESALE_OFFER: { ar: "عرض جملة", en: "Wholesale Offer" },
};

export function entityLabelFor(entityType: UniversalEntityType): { ar: string; en: string } {
  if (entityType in ENTITY_LABELS) {
    return ENTITY_LABELS[entityType as KnownEntityType];
  }
  const clean = entityType.replace(/_/g, " ").toLowerCase();
  return { ar: "بطاقة ذكية", en: clean.charAt(0).toUpperCase() + clean.slice(1) };
}
