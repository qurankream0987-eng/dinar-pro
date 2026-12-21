import { memo } from "react";
import { MapPin, Package, Sparkles, Star } from "lucide-react";
import { GlassCard3D } from "./GlassCard3D";

export interface OfferSummaryView {
  expired?: boolean;
  classification?: string;
  referencePriceVerified?: boolean;
  verifiedDiscountPercent?: number;
  verifiedReferencePrice?: string;
  minOrderQuantity?: number;
  wholesaleTiers?: Array<{ minQuantity: number; unitPrice: string }>;
  bundleItems?: unknown[];
  temporaryOffer?: { endsAt: string; percent: number; price: string };
}

export interface OfferView {
  id: string;
  title: string;
  category?: string;
  categoryId?: string;
  unitPrice?: number | string | null;
  currency?: string;
  imageUrl?: string | null;
  city?: string | null;
  area?: string | null;
  fulfilmentType?: string;
  availableQuantity?: number | null;
  inventoryMode?: string;
  isSponsored?: boolean;
  visualMatch?: "EXACT" | "PROBABLE" | "SIMILAR";
  rating?: number | null;
  reviewCount?: number;
  recommendationReasons?: string[];
  attributes?: Record<string, unknown>;
  offerSummary?: OfferSummaryView;
}

/** Matches artifacts/dinar/src/features/OfferCard.tsx props exactly. */
export interface OfferResultCardProps {
  offer: OfferView;
  eager?: boolean;
  onOpen?: () => void;
  conversational?: boolean;
  isBDinar?: boolean;
}

function stockStatus(offer: OfferView): { tone: "ok" | "low" | "out"; label: string } {
  if (offer.inventoryMode === "LIMITED" && typeof offer.availableQuantity === "number") {
    if (offer.availableQuantity <= 0) return { tone: "out", label: "نفدت الكمية" };
    if (offer.availableQuantity <= 3) return { tone: "low", label: `متبقي ${offer.availableQuantity}` };
  }
  return { tone: "ok", label: "متوفر" };
}

export const OfferResultCard = memo(function OfferResultCard({
  offer,
  eager,
  onOpen,
  conversational = true,
  isBDinar = false,
}: OfferResultCardProps) {
  const stock = stockStatus(offer);
  const out = stock.tone === "out";
  const place = [offer.city, offer.area].filter(Boolean).join(" · ");
  const facts = Object.entries(offer.attributes ?? {})
    .filter(([, value]) => value != null && value !== "" && !offer.title.includes(String(value)))
    .slice(0, 2)
    .map(([key, value]) =>
      /mileage|odometer|km/i.test(key) && Number.isFinite(Number(value))
        ? `${Number(value).toLocaleString("en")} كم`
        : String(value),
    );
  const summary = offer.offerSummary && !offer.offerSummary.expired ? offer.offerSummary : undefined;

  return (
    <GlassCard3D
      dir="rtl"
      tone={offer.isSponsored ? "GOLD" : out ? "WARNING" : "NEUTRAL"}
      ariaLabel={offer.title}
      testId={`card-listing-${offer.id}`}
      className={`w-full ${conversational ? "max-w-[340px]" : "max-w-[380px]"}`}
      maxTiltDeg={5}
    >
      <a
        href={`/listings/${offer.id}`}
        onClick={
          onOpen
            ? (event) => {
                event.preventDefault();
                onOpen();
              }
            : undefined
        }
        className="v2-glass-tap block focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-500"
      >
        {/* Media */}
        <div className={`relative aspect-[16/10] w-full overflow-hidden ${out ? "opacity-65 grayscale" : ""}`} style={{ background: "var(--v2-glass-bg-inset)" }}>
          {offer.imageUrl ? (
            <img
              src={offer.imageUrl}
              alt={offer.title}
              loading={eager ? "eager" : "lazy"}
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="grid h-full w-full place-items-center" style={{ color: "var(--v2-text-muted)" }}>
              <Package size={32} aria-hidden="true" />
            </div>
          )}

          {/* Top overlay badges */}
          <div className="absolute inset-x-2.5 top-2.5 flex flex-wrap items-center justify-between gap-1.5">
            {offer.isSponsored && (
              <span
                data-testid={`label-sponsored-${offer.id}`}
                className="inline-flex items-center gap-1 rounded-full border border-amber-400/50 bg-slate-950/75 px-2.5 py-0.5 text-[11px] font-bold text-amber-300 backdrop-blur-md"
                title="ظهر هذا العرض في موضع مدفوع لأنه يطابق بحثك"
              >
                <Sparkles size={11} aria-hidden="true" />
                إعلان ممول
              </span>
            )}
            {offer.visualMatch && (
              <span
                data-testid={`label-visual-match-${offer.id}`}
                data-match={offer.visualMatch}
                className="inline-flex items-center rounded-full bg-slate-950/75 px-2.5 py-0.5 text-[11px] font-semibold text-white backdrop-blur-md"
              >
                {offer.visualMatch === "EXACT" ? "مطابق للصورة" : offer.visualMatch === "PROBABLE" ? "مطابق محتمل" : "منتج مشابه"}
              </span>
            )}
          </div>

          {out && (
            <span className="absolute inset-x-0 bottom-0 bg-slate-950/80 py-1.5 text-center text-xs font-bold text-white">
              نفدت الكمية
            </span>
          )}
        </div>

        {/* Body */}
        <div className="space-y-2 p-3.5">
          {summary?.classification === "VERIFIED_DISCOUNT" && summary.verifiedDiscountPercent && (
            <div className="flex flex-wrap items-center gap-1.5" data-testid={`offer-integrity-${offer.id}`}>
              <span
                className="inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold"
                style={{ color: "var(--v2-tone-success-fg)", background: "var(--v2-tone-success-bg)" }}
              >
                خصم موثق -{summary.verifiedDiscountPercent}%
              </span>
              {summary.verifiedReferencePrice && (
                <span className="text-[11px] line-through" style={{ color: "var(--v2-text-muted)" }} dir="ltr">
                  {summary.verifiedReferencePrice}
                </span>
              )}
            </div>
          )}

          {summary?.classification === "WHOLESALE_PRICE" && (
            <span
              className="inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-bold"
              style={{ color: "var(--v2-tone-info-fg)", background: "var(--v2-tone-info-bg)" }}
            >
              سعر جملة{summary.minOrderQuantity ? ` · حد أدنى ${summary.minOrderQuantity}` : ""}
            </span>
          )}

          <h3 className="line-clamp-2 text-[14.5px] font-bold leading-snug" style={{ color: "var(--v2-text-primary)" }}>
            {offer.title}
          </h3>

          <div className="flex items-center justify-between gap-2">
            {offer.unitPrice == null ? (
              <span className="text-xs font-semibold" style={{ color: "var(--v2-text-muted)" }}>
                السعر عند التواصل
              </span>
            ) : (
              <span className="text-base font-extrabold tabular-nums" style={{ color: "var(--v2-accent-gold)" }} dir="ltr">
                {offer.unitPrice} {offer.currency ?? (isBDinar ? "KWD" : "JOD")}
              </span>
            )}
            <span
              data-testid={`status-card-inventory-${offer.id}`}
              className="inline-flex items-center gap-1 text-[11px] font-semibold"
              style={{
                color:
                  stock.tone === "ok"
                    ? "var(--v2-tone-success-fg)"
                    : stock.tone === "low"
                      ? "var(--v2-tone-warning-fg)"
                      : "var(--v2-tone-danger-fg)",
              }}
            >
              <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
              {stock.label}
            </span>
          </div>

          {offer.recommendationReasons && offer.recommendationReasons.length > 0 && (
            <ul className="space-y-0.5 text-[11px]" style={{ color: "var(--v2-text-secondary)" }} aria-label="سبب الاقتراح">
              {offer.recommendationReasons.slice(0, 2).map((reason) => (
                <li key={reason} className="truncate">• {reason}</li>
              ))}
            </ul>
          )}

          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 pt-1 text-[11.5px]" style={{ color: "var(--v2-text-muted)" }}>
            {place && (
              <span className="inline-flex items-center gap-1">
                <MapPin size={12} aria-hidden="true" />
                <span className="truncate">{place}</span>
              </span>
            )}
            {facts.map((fact) => (
              <span key={fact} className="truncate">· {fact}</span>
            ))}
            {typeof offer.rating === "number" && (
              <span className="ms-auto inline-flex items-center gap-0.5 font-semibold" style={{ color: "var(--v2-text-primary)" }}>
                <Star size={12} className="fill-amber-400 text-amber-400" aria-hidden="true" />
                <span dir="ltr">{offer.rating.toFixed(1)}</span>
                {offer.reviewCount ? <span style={{ color: "var(--v2-text-muted)" }}>({offer.reviewCount})</span> : null}
              </span>
            )}
          </div>
        </div>
      </a>
    </GlassCard3D>
  );
});
