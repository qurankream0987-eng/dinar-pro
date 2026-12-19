import React, { memo, useState } from "react";
import {
  AlertTriangle,
  BadgeCheck,
  Briefcase,
  Building2,
  CalendarClock,
  Check,
  Clock,
  Eye,
  EyeOff,
  ImageOff,
  MapPin,
  Package,
  Phone,
  ShieldCheck,
  Sparkles,
  Stethoscope,
  Store,
  Tag,
  UtensilsCrossed,
} from "lucide-react";
import { Button } from "@/ui/Button";
import { SmartImage } from "@/ui/Media";
import { UnifiedCardShell } from "../surface/UnifiedCardShell";
import {
  parseUniversalCardSpec,
  type PricingClassification,
  type PublicationStatus,
  type UniversalCardAction,
  type UniversalCardSpec,
  type UniversalSection,
} from "./universal-card-schema";

/**
 * Universal Smart Card Renderer (Sections 3C, 3D, 5, 8 & 9).
 *
 * ONE extensible, adaptive renderer built on `UnifiedCardShell`:
 * - Validates every spec with Zod before rendering (malformed specs show safe fallback).
 * - Adapts header icon, badge, and section emphasis to the entity type (Doctor/Clinic,
 *   Freelancer, Restaurant, Product, Store, Offer, Wholesale Offer, or unknown custom types).
 * - Clearly distinguishes Draft / Preview / Awaiting Confirmation / Published / Rejected / Unavailable.
 * - Never displays a verified discount badge unless `pricing.classification === "VERIFIED_DISCOUNT"`
 *   and `pricing.referencePriceVerified === true`.
 * - Never renders unsupported actions as clickable controls.
 */

const PUBLICATION_BADGE: Record<PublicationStatus, { ar: string; en: string; tone: "NEUTRAL" | "INFO" | "SUCCESS" | "WARNING" | "DANGER" | "GOLD" }> = {
  DRAFT: { ar: "مسودة · غير منشورة", en: "Draft — Unpublished", tone: "WARNING" },
  NEEDS_INFO: { ar: "تحتاج معلومات إضافية", en: "Needs Information", tone: "WARNING" },
  READY_FOR_PREVIEW: { ar: "جاهزة للمعاينة", en: "Ready for Preview", tone: "INFO" },
  AWAITING_CONFIRMATION: { ar: "بانتظار تأكيد النشر", en: "Awaiting Confirmation", tone: "GOLD" },
  PUBLISHED: { ar: "منشور", en: "Published", tone: "SUCCESS" },
  REJECTED: { ar: "مرفوض", en: "Rejected", tone: "DANGER" },
  UNAVAILABLE: { ar: "غير متاح", en: "Unavailable", tone: "NEUTRAL" },
};

const PRICING_BADGE: Record<PricingClassification, { ar: string; en: string; className: string }> = {
  VERIFIED_DISCOUNT: {
    ar: "خصم موثّق",
    en: "Verified Discount",
    className: "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  },
  UNVERIFIED_PROMO_PRICE: {
    ar: "سعر عرض (غير متحقق مرجعيًا)",
    en: "Promo Price (Unverified Reference)",
    className: "border-amber-500/40 bg-amber-500/15 text-amber-800 dark:text-amber-200",
  },
  LOW_PRICE: {
    ar: "سعر اقتصادي",
    en: "Low Price",
    className: "border-sky-500/35 bg-sky-500/12 text-sky-700 dark:text-sky-300",
  },
  BUNDLE_OFFER: {
    ar: "عرض حزمة",
    en: "Bundle Offer",
    className: "border-violet-500/35 bg-violet-500/12 text-violet-700 dark:text-violet-300",
  },
  WHOLESALE_PRICE: {
    ar: "سعر جملة",
    en: "Wholesale Price",
    className: "border-amber-500/40 bg-amber-500/12 text-amber-800 dark:text-amber-200",
  },
  FIXED: { ar: "سعر ثابت", en: "Fixed Price", className: "border-border bg-muted/60 text-foreground" },
  NEGOTIABLE: { ar: "قابل للتفاوض", en: "Negotiable", className: "border-border bg-muted/60 text-foreground" },
  QUOTE_REQUIRED: { ar: "السعر عند الطلب", en: "Price on request", className: "border-border bg-muted/60 text-muted-foreground" },
  PROJECT_BASED: { ar: "تسعير حسب المشروع", en: "Project-Based", className: "border-sky-500/35 bg-sky-500/10 text-sky-700 dark:text-sky-300" },
  HOURLY: { ar: "تسعير بالساعة", en: "Hourly Rate", className: "border-border bg-muted/60 text-foreground" },
};

const SOURCE_LABELS: Record<string, string> = {
  USER_DECLARED: "منك",
  IMAGE_INFERRED: "من الصورة — يحتاج تأكيدك",
  DINAR_DERIVED: "اقتراح جاسم",
  SERVER_FACT: "من بيانات الخادم",
  UNKNOWN: "غير معروف",
};

function EntityIcon({ entityType }: { entityType: string }) {
  switch (entityType) {
    case "DOCTOR":
    case "CLINIC":
      return <Stethoscope size={16} aria-hidden="true" />;
    case "FREELANCER":
    case "PROFESSIONAL":
      return <Briefcase size={16} aria-hidden="true" />;
    case "RESTAURANT":
      return <UtensilsCrossed size={16} aria-hidden="true" />;
    case "STORE":
    case "COMPANY":
      return <Building2 size={16} aria-hidden="true" />;
    case "OFFER":
    case "WHOLESALE_OFFER":
      return <Tag size={16} aria-hidden="true" />;
    default:
      return <Package size={16} aria-hidden="true" />;
  }
}

function SectionView({ section, preview, isEn }: { section: UniversalSection; preview: boolean; isEn: boolean }) {
  switch (section.kind) {
    case "SPECIALTY_SERVICES":
      return (
        <div className="space-y-2" data-testid="universal-section-services">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <h4 className="text-xs font-bold text-foreground">{section.label}</h4>
            {section.specialty && (
              <span className="rounded-full border border-primary/30 bg-primary/10 px-2.5 py-0.5 text-[11px] font-semibold text-primary">
                {section.specialty}
              </span>
            )}
          </div>
          {section.items.length > 0 ? (
            <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {section.items.map((item) => (
                <li key={item.id} className="rounded-xl border border-border/70 bg-background/70 px-3 py-2 text-xs">
                  <div className="flex items-center justify-between gap-2 font-semibold text-foreground">
                    <span>{item.name}</span>
                    {item.priceLabel && <bdi className="tabular-nums text-primary">{item.priceLabel}</bdi>}
                  </div>
                  {item.note && <p className="mt-0.5 text-[11px] text-muted-foreground">{item.note}</p>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">
              {isEn ? "No services added yet." : "لم تُضف خدمات بعد."}
            </p>
          )}
        </div>
      );

    case "SKILLS_PORTFOLIO":
      return (
        <div className="space-y-2.5" data-testid="universal-section-skills">
          <h4 className="text-xs font-bold text-foreground">{section.label}</h4>
          {section.experience && <p className="text-xs text-muted-foreground">{section.experience}</p>}
          {section.skills.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {section.skills.map((skill) => (
                <span key={skill} className="rounded-lg border border-border/70 bg-muted/45 px-2.5 py-1 text-[11px] font-medium text-foreground">
                  {skill}
                </span>
              ))}
            </div>
          )}
          {section.portfolioItems.length > 0 && (
            <ul className="space-y-1.5">
              {section.portfolioItems.map((work) => (
                <li key={work.id} className="rounded-xl border border-border/60 bg-background/70 px-3 py-2 text-xs">
                  <div className="font-semibold text-foreground">{work.title}</div>
                  {work.summary && <p className="mt-0.5 text-[11px] text-muted-foreground">{work.summary}</p>}
                </li>
              ))}
            </ul>
          )}
        </div>
      );

    case "MENU_ITEMS":
      return (
        <div className="space-y-2" data-testid="universal-section-menu">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <h4 className="text-xs font-bold text-foreground">{section.label}</h4>
            {section.cuisine && (
              <span className="rounded-full border border-amber-500/35 bg-amber-500/12 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:text-amber-200">
                {section.cuisine}
              </span>
            )}
          </div>
          {section.items.length > 0 ? (
            <ul className="divide-y divide-border/60 rounded-xl border border-border/70 bg-background/70">
              {section.items.map((item) => (
                <li key={item.id} className="flex items-start justify-between gap-3 px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-foreground">{item.name}</div>
                    {(item.servings || item.description) && (
                      <p className="mt-0.5 text-[11px] text-muted-foreground">
                        {[item.servings, item.description].filter(Boolean).join(" · ")}
                      </p>
                    )}
                  </div>
                  {item.priceLabel && (
                    <bdi className="shrink-0 font-bold tabular-nums text-foreground">{item.priceLabel}</bdi>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-muted-foreground">
              {isEn ? "No menu items added yet." : "لم تُضف أصناف للقائمة بعد."}
            </p>
          )}
        </div>
      );

    case "SPECS":
      return (
        <div className="space-y-1.5" data-testid="universal-section-specs">
          <h4 className="text-xs font-bold text-foreground">{section.label}</h4>
          <dl className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
            {section.rows.map((row) => (
              <div
                key={row.key}
                data-testid={`draft-field-${row.key}`}
                data-source={row.source}
                className="rounded-xl border border-border/60 bg-background/70 px-3 py-2 text-xs"
              >
                <dt className="text-[11px] text-muted-foreground">{row.label}</dt>
                <dd className="mt-0.5 font-medium text-foreground">
                  {row.value}
                  {!preview && row.source && (
                    <span className="ms-1.5 text-[10px] text-muted-foreground">
                      ({SOURCE_LABELS[row.source] ?? row.source})
                    </span>
                  )}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      );

    case "HOURS_LOCATION":
      return (
        <div className="flex flex-wrap gap-3 rounded-xl border border-border/60 bg-muted/25 px-3 py-2 text-xs text-muted-foreground" data-testid="universal-section-location">
          {(section.city || section.area) && (
            <span className="inline-flex items-center gap-1.5">
              <MapPin size={13} aria-hidden="true" />
              {[section.city, section.area].filter(Boolean).join(" — ")}
            </span>
          )}
          {section.workingHours && (
            <span className="inline-flex items-center gap-1.5">
              <Clock size={13} aria-hidden="true" />
              {section.workingHours}
            </span>
          )}
        </div>
      );

    case "OFFER_TERMS":
      return (
        <div className="space-y-2 rounded-xl border border-amber-500/30 bg-amber-500/[0.06] p-3 text-xs" data-testid="universal-section-offer-terms">
          <h4 className="font-bold text-foreground">{section.label}</h4>
          {section.validityLabel && (
            <p className="inline-flex items-center gap-1.5 text-muted-foreground">
              <CalendarClock size={13} aria-hidden="true" />
              <span>{section.validityLabel}</span>
            </p>
          )}
          {section.quantityLimitLabel && (
            <p className="font-medium text-foreground">{section.quantityLimitLabel}</p>
          )}
          {section.bundleExtras.length > 0 && (
            <div className="space-y-1">
              <span className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                {isEn ? "Included extras:" : "إضافات مشمولة في العرض:"}
              </span>
              <ul className="list-disc ps-4 text-foreground">
                {section.bundleExtras.map((extra) => (
                  <li key={extra}>{extra}</li>
                ))}
              </ul>
            </div>
          )}
          {section.conditions.length > 0 && (
            <ul className="list-disc space-y-0.5 ps-4 text-muted-foreground">
              {section.conditions.map((cond) => (
                <li key={cond}>{cond}</li>
              ))}
            </ul>
          )}
        </div>
      );

    case "WHOLESALE_TIERS":
      return (
        <div className="space-y-1.5 rounded-xl border border-amber-500/35 bg-amber-500/10 p-3 text-xs" data-testid="universal-section-wholesale">
          <h4 className="font-bold text-foreground">{section.label}</h4>
          <div className="flex flex-wrap gap-4">
            <span>
              {isEn ? "Min. order:" : "الحد الأدنى للطلب:"}{" "}
              <strong className="tabular-nums text-foreground">{section.minOrderQuantity}</strong>
            </span>
            <span>
              {isEn ? "Unit price:" : "سعر الوحدة:"}{" "}
              <strong className="tabular-nums text-foreground">
                <bdi>{section.unitPriceLabel}</bdi>
              </strong>
            </span>
            {section.minimumTotalLabel && (
              <span>
                {isEn ? "Min. total:" : "إجمالي الحد الأدنى:"}{" "}
                <strong className="tabular-nums text-foreground">
                  <bdi>{section.minimumTotalLabel}</bdi>
                </strong>
              </span>
            )}
          </div>
          {section.conditions.length > 0 && (
            <ul className="list-disc ps-4 text-muted-foreground">
              {section.conditions.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          )}
        </div>
      );

    case "AVAILABILITY":
      return (
        <div className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground" data-testid="universal-section-availability">
          <ShieldCheck size={13} aria-hidden="true" />
          <span>{section.label}</span>
        </div>
      );

    case "CONTACT_PUBLIC":
      return (
        <div className="rounded-xl border border-border/60 bg-background/70 px-3 py-2 text-xs" data-testid="universal-section-contact">
          <div className="flex items-center gap-1.5 font-semibold text-foreground">
            <Phone size={13} aria-hidden="true" />
            <span>{section.label}</span>
          </div>
          {section.authorized && section.channels.length > 0 ? (
            <ul className="mt-1 space-y-0.5 text-muted-foreground">
              {section.channels.map((ch) => (
                <li key={ch}>{ch}</li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-[11px] text-muted-foreground">
              {section.note ??
                (isEn
                  ? "Public contact details appear only after owner authorization."
                  : "تظهر وسائل التواصل العامة فقط بعد موافقة صاحب البطاقة.")}
            </p>
          )}
        </div>
      );

    case "MISSING_FIELDS":
      if (preview || section.fields.length === 0) return null;
      return (
        <div role="status" className="rounded-xl border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs" data-testid="draft-missing">
          <span className="font-semibold text-foreground">{isEn ? "Missing: " : "ناقص: "}</span>
          <span>{section.fields.map((f) => f.label).join("، ")}</span>
        </div>
      );
  }
}

export interface UniversalSmartCardRendererProps {
  spec: unknown;
  dir?: "rtl" | "ltr";
  active?: boolean;
  onAction?: (action: UniversalCardAction) => void;
  onSend?: (command: string) => void;
  /** Optional toggleable buyer-preview mode for draft cards. */
  allowPreviewToggle?: boolean;
  testId?: string;
}

export const UniversalSmartCardRenderer = memo(function UniversalSmartCardRenderer({
  spec: rawSpec,
  dir = "rtl",
  active = true,
  onAction,
  onSend,
  allowPreviewToggle = false,
  testId,
}: UniversalSmartCardRendererProps) {
  const [preview, setPreview] = useState(false);
  const isEn = dir === "ltr";
  const spec = parseUniversalCardSpec(rawSpec);

  if (!spec) {
    return (
      <UnifiedCardShell
        label={isEn ? "Invalid card" : "بطاقة غير متاحة"}
        dir={dir}
        state="ERROR"
        testId={testId ?? "universal-card-invalid"}
        stateMessage={
          isEn
            ? "This card could not be validated. Please request it again in the conversation."
            : "تعذر التحقق من بيانات هذه البطاقة. يمكنك إعادة الطلب في المحادثة."
        }
      />
    );
  }

  const pubMeta = PUBLICATION_BADGE[spec.publicationStatus];
  const isDraft =
    spec.publicationStatus === "DRAFT" ||
    spec.publicationStatus === "NEEDS_INFO" ||
    spec.publicationStatus === "READY_FOR_PREVIEW" ||
    spec.publicationStatus === "AWAITING_CONFIRMATION";

  const visibleActions = spec.actions.filter((a) => a.supported);
  const handleAction = (action: UniversalCardAction) => {
    if (!action.supported) return;
    if (action.kind === "TOGGLE_PREVIEW") {
      setPreview((v) => !v);
      return;
    }
    if (onAction) {
      onAction(action);
      return;
    }
    if (action.command && onSend) {
      onSend(action.command);
    }
  };

  const pricing = spec.pricing;
  const pricingBadge = pricing ? PRICING_BADGE[pricing.classification] : undefined;

  return (
    <UnifiedCardShell
      label={spec.title}
      size="WIDE"
      dir={dir}
      state={spec.state}
      tone={spec.publicationStatus === "REJECTED" ? "DANGER" : spec.publicationStatus === "AWAITING_CONFIRMATION" ? "GOLD" : "NEUTRAL"}
      testId={testId ?? "universal-smart-card"}
      header={
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="grid size-8 shrink-0 place-items-center rounded-xl border border-border/70 bg-muted/50 text-primary">
              <EntityIcon entityType={spec.entityType} />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold text-muted-foreground">
                <span data-testid="universal-entity-label">
                  {isEn ? spec.entityLabelEn ?? spec.entityLabelAr : spec.entityLabelAr}
                </span>
                {spec.sellerName && (
                  <>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1">
                      <Store size={11} aria-hidden="true" />
                      {spec.sellerName}
                      {spec.sellerVerified && <BadgeCheck size={12} className="text-emerald-500" aria-hidden="true" />}
                    </span>
                  </>
                )}
              </div>
              <h3 className="truncate text-sm font-bold text-foreground" data-testid="draft-field-title">
                {spec.title}
              </h3>
            </div>
          </div>

          <span
            data-testid="draft-status-badge"
            data-publication-status={spec.publicationStatus}
            className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border/70 bg-muted/50 px-2.5 py-0.5 text-[11px] font-semibold text-foreground"
          >
            {preview ? (isEn ? "Preview — Unpublished" : "معاينة · غير منشورة") : isEn ? pubMeta.en : pubMeta.ar}
          </span>
        </div>
      }
      footer={
        visibleActions.length > 0 || (allowPreviewToggle && isDraft) ? (
          <div className="flex flex-wrap items-center gap-2" data-testid="universal-card-actions">
            {active &&
              !preview &&
              visibleActions.map((action) => (
                <Button
                  key={action.id}
                  size="sm"
                  variant={action.emphasis === "PRIMARY" ? "gold" : action.emphasis === "GHOST" ? "ghost" : "secondary"}
                  onClick={() => handleAction(action)}
                  data-testid={action.testId ?? `universal-action-${action.id}`}
                >
                  {action.kind === "CONFIRM_PUBLISH" && <Check size={14} aria-hidden="true" />}
                  {action.label}
                </Button>
              ))}
            {allowPreviewToggle && isDraft && (
              <Button
                size="sm"
                variant="ghost"
                icon={preview ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                onClick={() => setPreview((v) => !v)}
                aria-pressed={preview}
                data-testid="draft-preview-toggle"
              >
                {preview ? (isEn ? "Back to draft" : "رجوع للمراجعة") : isEn ? "Preview" : "معاينة"}
              </Button>
            )}
          </div>
        ) : undefined
      }
    >
      <div
        className="space-y-3"
        data-testid="universal-card-body"
        data-entity-type={spec.entityType}
        data-purpose={spec.purpose}
        data-preview={preview ? "true" : undefined}
      >
        {/* Media Gallery (only real uploaded/verified images; honest empty state for drafts) */}
        {spec.media.length > 0 ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3" data-testid="draft-review-photos">
            <div className="overflow-hidden rounded-xl border border-border/70 sm:col-span-2">
              <SmartImage src={spec.media[0]!.url} alt={spec.media[0]!.alt} />
            </div>
            {spec.media.length > 1 && (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-1">
                {spec.media.slice(1, 3).map((m) => (
                  <div key={m.url} className="overflow-hidden rounded-xl border border-border/70">
                    <SmartImage src={m.url} alt={m.alt} />
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : isDraft ? (
          <div className="flex items-center gap-2 rounded-xl border border-dashed border-border/80 bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground" data-testid="draft-no-photo">
            <ImageOff size={16} aria-hidden="true" />
            <span>{isEn ? "No image uploaded yet" : "لا توجد صورة بعد"}</span>
          </div>
        ) : null}

        {/* Pricing & Offer Integrity Block */}
        {pricing && pricingBadge && (
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/30 px-3 py-2.5"
            data-testid="universal-pricing-block"
            data-pricing-classification={pricing.classification}
          >
            <div className="flex flex-wrap items-baseline gap-2">
              <bdi className="text-base font-extrabold tabular-nums text-foreground" data-testid="draft-field-unitPrice">
                {pricing.displayLabel}
              </bdi>
              {pricing.originalPriceLabel && (
                <bdi className="text-xs text-muted-foreground line-through tabular-nums" data-testid="universal-original-price">
                  {pricing.originalPriceLabel}
                </bdi>
              )}
              {pricing.classification === "VERIFIED_DISCOUNT" &&
                pricing.referencePriceVerified &&
                pricing.verifiedDiscountPercent !== undefined && (
                  <span
                    data-testid="universal-verified-discount-pct"
                    className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-bold text-emerald-700 dark:text-emerald-300"
                  >
                    -{pricing.verifiedDiscountPercent}%
                  </span>
                )}
            </div>
            <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${pricingBadge.className}`}>
              <Sparkles size={11} aria-hidden="true" />
              {isEn ? pricingBadge.en : pricingBadge.ar}
            </span>
            {pricing.note && <p className="w-full text-[11px] text-muted-foreground">{pricing.note}</p>}
          </div>
        )}

        {/* Expired Offer Guard */}
        {spec.offerMeta?.expired && (
          <div role="alert" className="flex items-center gap-2 rounded-xl border border-destructive/35 bg-destructive/10 px-3 py-2 text-xs text-destructive" data-testid="universal-offer-expired">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{isEn ? "This offer has expired." : "انتهت صلاحية هذا العرض."}</span>
          </div>
        )}

        {/* Description */}
        {spec.description && (
          <p className="text-xs leading-relaxed text-foreground/90">{spec.description}</p>
        )}

        {/* Adaptive Sections */}
        {spec.sections.map((section, idx) => (
          <SectionView key={`${section.kind}-${idx}`} section={section} preview={preview} isEn={isEn} />
        ))}

        {/* Server Validation Blockers */}
        {!preview && spec.validation && spec.validation.blockers.length > 0 && (
          <div role="alert" className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs" data-testid="universal-validation-blockers">
            <ul className="list-disc space-y-0.5 ps-4 text-foreground">
              {spec.validation.blockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
          </div>
        )}

        {/* Notice */}
        {spec.notice && (
          <p className="text-[11px] text-muted-foreground">
            {preview
              ? isEn
                ? "This is how the card will appear after publication. Not published yet."
                : "هكذا ستظهر البطاقة للمشترين بعد نشرها. لم تُنشر بعد."
              : spec.notice}
          </p>
        )}
      </div>
    </UnifiedCardShell>
  );
});
