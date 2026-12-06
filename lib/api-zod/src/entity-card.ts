/**
 * Universal entity cards — one typed contract for "a place or provider someone can reach":
 * a clinic or medical centre, a medical service, a store, a product, a restaurant, a service
 * provider, a company or any other activity. Each kind is a row in ENTITY_KIND_SPECS (labels,
 * icon, what its services are called; since the contact-first release every kind needs a public
 * contact and a photo to be published), so a new
 * kind is a new row, not a new engine.
 *
 * The card is never rendered directly: `composeEntitySurface` and `composeEntityDirectory` map it
 * onto the existing ComposedSurface primitives (header, text, facts, gallery, table, notice,
 * options, actions) and the existing renderer draws it. Every value comes from a stored record:
 * a missing field stays missing (never a placeholder number, price or button). The phone is a
 * CALL action only when the owner published it with consent; a booking/request is a NAVIGATE to
 * a real in-app page only when the server says one exists.
 */
import { z } from "zod";
import {
  ComposedSurfaceSchema,
  SURFACE_ICONS,
  type ComposedSurface,
  type SurfaceAction,
  type SurfaceSection,
} from "./surface-composition";

export const ENTITY_CARD_VERSION = 1 as const;

export const ENTITY_KINDS = [
  "CLINIC",
  "MEDICAL_SERVICE",
  "STORE",
  "PRODUCT",
  "RESTAURANT",
  "SERVICE_PROVIDER",
  "COMPANY",
  "OTHER",
] as const;
export type EntityKind = (typeof ENTITY_KINDS)[number];
export type EntityLocale = "ar" | "en";

type IconName = (typeof SURFACE_ICONS)[number];

export interface EntityKindSpec {
  label: Record<EntityLocale, string>;
  icon: IconName;
  /** What this kind's offered items are called on the card. */
  servicesLabel: Record<EntityLocale, string>;
  /** Publishing a business of this kind needs a public contact the owner consented to show. */
  requiresPublicContact: boolean;
  /** Whether a booking/request entry point is meaningful (shown only if the server offers one). */
  bookable: boolean;
}

export const ENTITY_KIND_SPECS: Record<EntityKind, EntityKindSpec> = {
  CLINIC: { label: { ar: "عيادة / مركز طبي", en: "Clinic / medical centre" }, icon: "HEALTH", servicesLabel: { ar: "الخدمات والتخصصات", en: "Services and specialties" }, requiresPublicContact: true, bookable: true },
  MEDICAL_SERVICE: { label: { ar: "خدمة طبية", en: "Medical service" }, icon: "HEALTH", servicesLabel: { ar: "الخدمات", en: "Services" }, requiresPublicContact: true, bookable: true },
  STORE: { label: { ar: "متجر", en: "Store" }, icon: "STORE", servicesLabel: { ar: "المنتجات", en: "Products" }, requiresPublicContact: true, bookable: false },
  PRODUCT: { label: { ar: "منتج", en: "Product" }, icon: "TAG", servicesLabel: { ar: "الخيارات", en: "Options" }, requiresPublicContact: true, bookable: false },
  RESTAURANT: { label: { ar: "مطعم", en: "Restaurant" }, icon: "FOOD", servicesLabel: { ar: "قائمة الطعام", en: "Menu" }, requiresPublicContact: true, bookable: false },
  SERVICE_PROVIDER: { label: { ar: "مزود خدمة", en: "Service provider" }, icon: "BRIEFCASE", servicesLabel: { ar: "الخدمات", en: "Services" }, requiresPublicContact: true, bookable: true },
  COMPANY: { label: { ar: "شركة", en: "Company" }, icon: "BRIEFCASE", servicesLabel: { ar: "الخدمات", en: "Services" }, requiresPublicContact: true, bookable: false },
  OTHER: { label: { ar: "نشاط", en: "Business" }, icon: "INFO", servicesLabel: { ar: "ما يقدمه", en: "Offerings" }, requiresPublicContact: true, bookable: false },
};

const text = (max: number) => z.string().trim().min(1).max(max);
const path = z.string().regex(/^\/(?!\/)[A-Za-z0-9/_\-?=&.%]{0,159}$/);

const PhoneSchema = z.object({ e164: z.string().regex(/^\+[1-9][0-9]{6,14}$/), display: z.string().regex(/^\+?[0-9][0-9 \-]{5,22}$/) }).strict();

export const EntityCardSchema = z.object({
  version: z.literal(ENTITY_CARD_VERSION),
  kind: z.enum(ENTITY_KINDS),
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  name: text(120),
  /** The stored category label (e.g. «عيادة أسنان»); the kind label is used when absent. */
  typeLabel: text(80).optional(),
  specialty: text(80).optional(),
  description: text(700).optional(),
  /** Declared offerings; `price` is the stored price as displayed, null when not declared. */
  services: z.array(z.object({
    key: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    name: text(120),
    price: text(60).nullable(),
  }).strict()).max(12).default([]),
  images: z.array(z.object({
    src: z.string().min(1).max(700),
    alt: z.string().trim().max(120).default(""),
  }).strict()).max(6).default([]),
  location: z.object({ city: text(60).optional(), area: text(60).optional(), line: text(160).optional() }).strict().optional(),
  /** Present only when the owner published the number with consent. */
  phone: PhoneSchema.optional(),
  /** Up to two more numbers published under the same consent. */
  additionalPhones: z.array(PhoneSchema).max(2).default([]),
  /** Other public contacts (shown as text; no invented links). */
  contacts: z.array(z.object({ kind: z.enum(["EMAIL", "WEBSITE"]), value: text(200) }).strict()).max(2).default([]),
  hours: text(120).optional(),
  /** A real in-app booking/request page; absent when the business offers none. */
  booking: z.object({ path, label: text(40) }).strict().optional(),
  /** The business's public page in DINAR. */
  profilePath: path.optional(),
  verified: z.boolean(),
}).strict();
export type EntityCard = z.infer<typeof EntityCardSchema>;
export type EntityCardInput = z.input<typeof EntityCardSchema>;

const L = {
  ar: {
    call: "اتصال", callSeller: "اتصل بالبائع", profile: "عرض الصفحة", verified: "نشاط موثّق", unverified: "غير موثّق",
    type: "النوع", specialty: "التخصص", location: "الموقع", phone: "الهاتف", email: "البريد", website: "الموقع الإلكتروني", hours: "ساعات العمل",
    service: "الخدمة", price: "السعر", noPrice: "غير معلن", photos: "صور",
    noServices: "لم يعلن هذا النشاط خدمات أو أسعارًا بعد.",
    noPhone: "لم ينشر هذا النشاط رقم تواصل عامًا بعد.",
    noLocation: "غير محدد",
    source: "من سجلات جاسم",
    empty: "لا توجد أنشطة منشورة وموثّقة تطابق طلبك في هذا السوق حاليًا.",
    unavailable: "تعذّر البحث في الأنشطة الآن؛ لم يُعرض أي نتيجة غير مؤكدة.",
    results: "أنشطة مطابقة",
  },
  en: {
    call: "Call", callSeller: "Call the seller", profile: "View page", verified: "Verified business", unverified: "Not verified",
    type: "Type", specialty: "Specialty", location: "Location", phone: "Phone", email: "Email", website: "Website", hours: "Hours",
    service: "Service", price: "Price", noPrice: "Not declared", photos: "Photos",
    noServices: "This business has not declared services or prices yet.",
    noPhone: "This business has not published a public phone yet.",
    noLocation: "Not specified",
    source: "From Jassim records",
    empty: "No published, verified businesses match your request in this market yet.",
    unavailable: "Business search is unavailable right now; no unconfirmed result is shown.",
    results: "Matching businesses",
  },
} as const;

/** Non-ASCII characters in a stored image URL are percent-encoded (the surface accepts ASCII URLs). */
const imageSrc = (src: string) => src.replace(/[^\x21-\x7e]/gu, (char) => encodeURIComponent(char));

const locationText = (card: EntityCard) =>
  [card.location?.area, card.location?.city].filter(Boolean).join("، ") || undefined;
const testKey = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 40) || "x";

function callAction(card: EntityCard, locale: EntityLocale, emphasis: "PRIMARY" | "SECONDARY"): SurfaceAction | undefined {
  if (!card.phone) return undefined;
  const verb = card.kind === "PRODUCT" ? L[locale].callSeller : L[locale].call;
  return { kind: "CALL", label: `${verb} ${card.phone.display}`.slice(0, 80), phone: card.phone.e164, display: card.phone.display, emphasis, icon: "PHONE", testId: `entity-call-${testKey(card.id)}` };
}
/** The extra published numbers, each its own call link. */
function extraCallActions(card: EntityCard, locale: EntityLocale): SurfaceAction[] {
  if (!card.phone) return [];
  return card.additionalPhones.map((phone, index) => ({ kind: "CALL" as const, label: `${L[locale].call} ${phone.display}`.slice(0, 80), phone: phone.e164, display: phone.display, emphasis: "SECONDARY" as const, icon: "PHONE" as const, testId: `entity-call-${testKey(card.id)}-${index + 2}` }));
}

/** One entity as a full card. Returns a validated ComposedSurface (throws on an invalid card). */
export function composeEntitySurface(input: EntityCardInput, locale: EntityLocale = "ar"): ComposedSurface {
  const card = EntityCardSchema.parse(input);
  const t = L[locale];
  const spec = ENTITY_KIND_SPECS[card.kind];
  const sections: SurfaceSection[] = [];
  sections.push({
    type: "header",
    title: card.name,
    subtitle: card.typeLabel ?? spec.label[locale],
    icon: spec.icon,
    badge: card.verified ? { label: t.verified, tone: "SUCCESS" } : { label: t.unverified, tone: "NEUTRAL" },
    source: t.source,
  });
  if (card.description) sections.push({ type: "text", text: card.description });
  const facts: Array<{ label: string; value: string; ltr?: boolean; emphasis?: "STRONG"; testId?: string }> = [
    { label: t.type, value: card.typeLabel ?? spec.label[locale] },
  ];
  if (card.specialty) facts.push({ label: t.specialty, value: card.specialty });
  facts.push({ label: t.location, value: [card.location?.line, locationText(card)].filter(Boolean).join(" — ") || t.noLocation });
  if (card.phone) facts.push({ label: t.phone, value: card.phone.display, ltr: true, emphasis: "STRONG", testId: `entity-phone-${testKey(card.id)}` });
  if (card.phone) card.additionalPhones.forEach((phone, index) => facts.push({ label: t.phone, value: phone.display, ltr: true, emphasis: "STRONG", testId: `entity-phone-${testKey(card.id)}-${index + 2}` }));
  for (const contact of card.contacts) facts.push({ label: contact.kind === "EMAIL" ? t.email : t.website, value: contact.value.slice(0, 120), ltr: true });
  if (card.hours) facts.push({ label: t.hours, value: card.hours });
  sections.push({ type: "facts", rows: facts });
  const images = card.images.filter((image) => /^(?:\/(?!\/)|https:\/\/)/.test(image.src)).map((image) => ({ ...image, src: imageSrc(image.src) }));
  if (images.length) sections.push({ type: "gallery", label: `${t.photos} ${card.name}`.slice(0, 80), items: images });
  if (card.services.length)
    sections.push({
      type: "table",
      label: spec.servicesLabel[locale],
      columns: [{ key: "name", label: t.service, kind: "TEXT" }, { key: "price", label: t.price, kind: "MONEY" }],
      rows: card.services.map((service) => ({ key: service.key, cells: [{ display: service.name }, { display: service.price ?? t.noPrice }] })),
    });
  else sections.push({ type: "text", text: t.noServices, muted: true, testId: "entity-no-services" });
  if (!card.phone && spec.requiresPublicContact) sections.push({ type: "notice", tone: "INFO", text: t.noPhone, testId: "entity-no-phone" });
  const actions: SurfaceAction[] = [];
  const call = callAction(card, locale, "PRIMARY");
  if (call) actions.push(call, ...extraCallActions(card, locale));
  if (card.booking && spec.bookable) actions.push({ kind: "NAVIGATE", label: card.booking.label, path: card.booking.path, emphasis: call ? "SECONDARY" : "PRIMARY", icon: "CLOCK", testId: `entity-book-${testKey(card.id)}` });
  if (card.profilePath) actions.push({ kind: "NAVIGATE", label: t.profile, path: card.profilePath, emphasis: "QUIET", icon: spec.icon, testId: `entity-profile-${testKey(card.id)}` });
  if (actions.length) sections.push({ type: "actions", items: actions });
  return ComposedSurfaceSchema.parse({
    version: 1,
    label: card.name.slice(0, 80),
    size: "MEDIUM",
    state: "READY",
    testId: `entity-card-${testKey(card.id)}`,
    status: card.kind,
    sections,
  });
}

/**
 * Several entities as one results card (up to six, the options limit). Each option keeps the
 * phone visible as a fact and offers at most two real actions: call and the public page.
 * `state` EMPTY/UNAVAILABLE produce an honest card with no result and no action.
 */
export function composeEntityDirectory(
  inputs: EntityCardInput[],
  locale: EntityLocale = "ar",
  options: { title?: string; state?: "READY" | "EMPTY" | "UNAVAILABLE" } = {},
): ComposedSurface {
  const t = L[locale];
  const cards = inputs.map((input) => EntityCardSchema.parse(input)).slice(0, 6);
  const title = (options.title ?? t.results).slice(0, 120);
  if (options.state === "UNAVAILABLE" || !cards.length) {
    const unavailable = options.state === "UNAVAILABLE";
    return ComposedSurfaceSchema.parse({
      version: 1, label: title.slice(0, 80), size: "COMPACT", state: unavailable ? "UNAVAILABLE" : "EMPTY", testId: "entity-directory",
      sections: [
        { type: "header", title, icon: "PIN" },
        { type: "notice", tone: unavailable ? "WARNING" : "INFO", text: unavailable ? t.unavailable : t.empty, testId: unavailable ? "entity-directory-unavailable" : "entity-directory-empty" },
      ],
    });
  }
  if (cards.length === 1 && !options.title) return composeEntitySurface(cards[0]!, locale);
  return ComposedSurfaceSchema.parse({
    version: 1,
    label: title.slice(0, 80),
    size: "WIDE",
    state: "READY",
    testId: "entity-directory",
    sections: [
      { type: "header", title, icon: "PIN", source: t.source },
      {
        type: "options",
        label: title.slice(0, 80),
        layout: "GRID",
        items: cards.map((card) => {
          const spec = ENTITY_KIND_SPECS[card.kind];
          const facts: Array<{ label: string; value: string; ltr?: boolean; emphasis?: "STRONG"; testId?: string }> = [];
          const where = locationText(card);
          if (where) facts.push({ label: t.location, value: where });
          if (card.specialty) facts.push({ label: t.specialty, value: card.specialty });
          if (card.phone) facts.push({ label: t.phone, value: card.phone.display, ltr: true, emphasis: "STRONG", testId: `entity-phone-${testKey(card.id)}` });
          const priced = card.services.find((service) => service.price);
          if (priced) facts.push({ label: priced.name.slice(0, 80), value: priced.price! });
          const actions: SurfaceAction[] = [];
          const call = callAction(card, locale, "SECONDARY");
          if (call) actions.push(call);
          if (card.profilePath) actions.push({ kind: "NAVIGATE", label: t.profile, path: card.profilePath, emphasis: "QUIET", icon: spec.icon, testId: `entity-profile-${testKey(card.id)}` });
          return {
            key: testKey(card.id),
            title: card.name,
            subtitle: card.typeLabel ?? spec.label[locale],
            ...(card.verified ? { badge: { label: t.verified, tone: "SUCCESS" as const } } : {}),
            ...(card.images[0] && /^(?:\/(?!\/)|https:\/\/)/.test(card.images[0].src) ? { image: { src: imageSrc(card.images[0].src), alt: card.images[0].alt || card.name.slice(0, 120) } } : {}),
            ...(facts.length ? { facts: facts.slice(0, 8) } : {}),
            ...(actions.length ? { actions } : {}),
            status: card.kind,
            testId: `entity-option-${testKey(card.id)}`,
          };
        }),
      },
    ],
  });
}
