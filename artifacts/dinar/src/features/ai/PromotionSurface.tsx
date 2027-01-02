import { useState, type ReactNode } from "react";
import { EmbeddedPayment } from "./EmbeddedPayment";
import { PendingNotice } from "./SmartSurfaces";
import { Check, Megaphone, Pause, Play, SlidersHorizontal, Sparkles, X } from "lucide-react";
import { Button } from "@/ui/Button";
import { api } from "@/account/Account";
import { friendlyError } from "@/lib/errors";
import { minorToDecimal } from "@workspace/global";
import type { PromotionCampaign, PromotionPayload, PromotionPlan } from "./promotion-types";
import { conversationActionMessage } from "@workspace/api-zod/conversation-runtime";
import { FactList, SurfacePanel, factRows } from "./surface/primitives";
import { BirdSurface, type BirdCardPayload } from "./JassimBird";

type Send = (text: string) => void;

const STATUS_LABELS: Record<string, string> = {
  PENDING_PAYMENT: "بانتظار الدفع التجريبي",
  SCHEDULED: "مجدول",
  ACTIVE: "نشط",
  PAUSED: "موقوف مؤقتًا",
  EXPIRED: "منتهي",
  CANCELLED: "ملغى",
  PAYMENT_FAILED: "فشل الدفع التجريبي",
};

const day = (value: string) => new Date(value).toLocaleDateString("ar", { year: "numeric", month: "short", day: "numeric" });
const days = (count: number) => `${count} ${count === 1 ? "يوم" : count === 2 ? "يومان" : count <= 10 ? "أيام" : "يومًا"}`;

function SimulationNote() {
  return (
    <p className="mt-2 rounded-lg bg-muted/50 p-2 text-xs text-muted-foreground" data-testid="promotion-simulation-note">
      دفع تجريبي فقط (TEST_NO_TRANSFER): لا تُحوّل أموال حقيقية. لا تجديد تلقائي، ولا يتغير معدل العمولة على الطلبات.
    </p>
  );
}

function PlanRow({ plan, index, onChoose }: { plan: PromotionPlan; index: number; onChoose?: () => void }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/40 p-2.5" data-testid={`promotion-plan-${index + 1}`}>
      <div className="min-w-0">
        <p className="break-words text-sm font-semibold">{plan.name}</p>
        <p className="text-xs text-muted-foreground">
          {days(plan.durationDays)} · <span className="num">{plan.priceLabel}</span>
        </p>
      </div>
      {onChoose && (
        <Button size="sm" variant="secondary" onClick={onChoose} aria-label={`اختيار خطة ${plan.name} لمدة ${days(plan.durationDays)}`}>
          اختيار
        </Button>
      )}
    </li>
  );
}

function CampaignFacts({ campaign }: { campaign: PromotionCampaign }) {
  return (
    <FactList
      rows={factRows([
        ["الإعلان", campaign.listingTitle],
        ["الحالة", <span key="s" data-testid="promotion-status" data-status={campaign.effectiveStatus}>{STATUS_LABELS[campaign.effectiveStatus] ?? campaign.effectiveStatus}</span>],
        ["الظهور", campaign.servingNote],
        ["المكان", campaign.placementLabel],
        ["المدة", days(campaign.durationDays)],
        ["السعر", <span key="p" className="num">{campaign.priceLabel}</span>],
        ["من", day(campaign.startsAt)],
        ["إلى", day(campaign.expiresAt)],
        ["التجديد", "لا تجديد تلقائي"],
      ])}
    />
  );
}

function CampaignActions({ campaign, send, ordinal }: { campaign: PromotionCampaign; send?: Send; ordinal?: number }) {
  if (!send) return null;
  const target = ordinal ? ` رقم ${ordinal}` : "";
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {campaign.canPause && (
        <Button size="sm" variant="secondary" icon={<Pause size={14} aria-hidden />} onClick={() => send(`أوقف الترويج${target}`)} data-testid={`promotion-pause${ordinal ? `-${ordinal}` : ""}`}>
          إيقاف مؤقت
        </Button>
      )}
      {campaign.canResume && (
        <Button size="sm" variant="primary" icon={<Play size={14} aria-hidden />} onClick={() => send(`استأنف الترويج${target}`)} data-testid={`promotion-resume${ordinal ? `-${ordinal}` : ""}`}>
          استئناف
        </Button>
      )}
      {campaign.canCancel && (
        <Button size="sm" variant="ghost" icon={<X size={14} aria-hidden />} onClick={() => send(`ألغ الترويج${target}`)} data-testid={`promotion-cancel${ordinal ? `-${ordinal}` : ""}`}>
          إلغاء الحملة
        </Button>
      )}
      {ordinal && (
        <Button size="sm" variant="ghost" onClick={() => send(`تفاصيل الحملة رقم ${ordinal}`)} data-testid={`promotion-details-${ordinal}`}>
          التفاصيل
        </Button>
      )}
    </div>
  );
}

function AdsPreferencesCardView({ card }: { card: Record<string, unknown> }) {
  const initial = Array.isArray(card.items)
    ? (card.items as { id: string; label: string; visible: boolean }[])
    : [];
  const [items, setItems] = useState(initial);
  const stored = card.allAds as { id: string; label: string; visible: boolean } | undefined;
  const [all, setAll] = useState(stored);
  const allOff = all?.visible === false;
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState("");
  const toggle = async (placement: string, visible: boolean) => {
    setBusy(placement);
    setError("");
    try {
      const res = (await api("/account/ad-preferences", "PUT", { placement, visible })) as {
        items?: { placement: string; visible: boolean }[];
      };
      if (placement === all?.id) setAll({ ...all, visible });
      else if (Array.isArray(res.items)) {
        const byId = new Map(res.items.map((item) => [item.placement, item.visible]));
        setItems((prev) => prev.map((row) => ({ ...row, visible: byId.get(row.id) ?? row.visible })));
      } else {
        setItems((prev) => prev.map((row) => (row.id === placement ? { ...row, visible } : row)));
      }
    } catch (e) {
      setError(friendlyError(e, "تعذر تحديث تفضيل الإعلانات."));
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="ai-surface mt-3 max-w-xl" aria-label="إعدادات إعلاناتي" data-testid="ads-preferences-card">
      <SurfacePanel>
        <p className="flex items-center gap-1.5 text-sm font-bold">
          <SlidersHorizontal size={16} aria-hidden />
          {typeof card.title === "string" ? card.title : "إعدادات إعلاناتي"}
        </p>
        {typeof card.note === "string" && <p className="mt-1 text-xs text-muted-foreground">{card.note}</p>}
        {all && (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-border p-2.5" data-testid="ads-pref-all" data-visible={all.visible ? "true" : "false"}>
            <span className="text-sm font-bold">{all.label}</span>
            <Button size="sm" variant={all.visible ? "secondary" : "primary"} loading={busy === all.id} onClick={() => void toggle(all.id, !all.visible)} data-testid="ads-pref-toggle-all">
              {all.visible ? "إيقاف الكل" : "تشغيل"}
            </Button>
          </div>
        )}
        {allOff && <p className="mt-2 text-xs text-muted-foreground">كل الإعلانات متوقفة عنك ما دام اشتراكك فعّالًا.</p>}
        <ul className="mt-3 space-y-2" hidden={allOff}>
          {items.map((item) => (
            <li key={item.id} className="flex items-center justify-between gap-2 rounded-lg bg-muted/40 p-2.5" data-testid={`ads-pref-${item.id}`} data-visible={item.visible ? "true" : "false"}>
              <span className="text-sm font-medium">{item.label}</span>
              <Button
                size="sm"
                variant={item.visible ? "secondary" : "ghost"}
                loading={busy === item.id}
                onClick={() => void toggle(item.id, !item.visible)}
                data-testid={`ads-pref-toggle-${item.id}`}
              >
                {item.visible ? "ظاهر (إخفاء)" : "مخفي (إظهار)"}
              </Button>
            </li>
          ))}
        </ul>
        {error && <p className="mt-2 text-xs text-destructive" role="alert">{error}</p>}
      </SurfacePanel>
    </section>
  );
}

function AdsAuxiliaryCardView({ card, send }: { card: Record<string, unknown>; send?: Send }) {
  const kind = String(card.kind ?? "");
  if (kind === "ADS_PREFERENCES") return <AdsPreferencesCardView card={card} />;
  if (kind === "ADS_GO_SELL") {
    const items = Array.isArray(card.items)
      ? (card.items as { listingId: string; title: string; rationaleAr: string; aggregatedDemandBadge?: string | null }[])
      : [];
    const threshold = typeof card.threshold === "number" ? card.threshold : 3;
    const reason = typeof card.reason === "string" ? card.reason : null;
    return (
      <section className="ai-surface mt-3 max-w-xl" aria-label="جاسم روح بيع لي" data-testid="ads-go-sell-card">
        <SurfacePanel>
          <p className="flex items-center gap-1.5 text-sm font-bold">
            <Sparkles size={16} aria-hidden />
            جاسم روح بيع لي
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            مطابقة طلبات المشترين المجمّعة (بحد خصوصية لا يقل عن {threshold} مهتمين، بلا كشف هويات وبلا ضمان بيع).
          </p>
          {items.length > 0 ? (
            <ul className="mt-3 space-y-2">
              {items.map((item, idx) => (
                <li key={item.listingId} className="rounded-lg bg-muted/40 p-2.5 text-sm" data-testid={`ads-go-sell-item-${idx + 1}`}>
                  <p className="font-semibold">«{item.title}»</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{item.rationaleAr}</p>
                  {item.aggregatedDemandBadge && <p className="mt-1 text-xs font-medium text-primary">{item.aggregatedDemandBadge}</p>}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">
              {reason === "NO_LISTINGS"
                ? "انشر منتجك أولًا لنفحص الطلبات المجمّعة في سوقك."
                : "لا توجد حاليًا مجموعة اهتمام تتجاوز حد الخصوصية."}
            </p>
          )}
          {send && (items.length > 0 || (card.salesAgent === true && reason !== "NO_LISTINGS")) && (
            <div className="mt-3 flex flex-wrap gap-2">
              {items.length > 0 && <Button size="sm" variant="secondary" onClick={() => send("روّج منتجي بنظام روح بيع لي")} data-testid="ads-go-sell-start">
                تجهيز حملة «روح بيع لي»
              </Button>}
              {card.salesAgent === true && <Button size="sm" variant="secondary" onClick={() => send("البائع والمسوّق")} data-testid="ads-go-sell-desk">
                حدود البيع والتقرير
              </Button>}
            </div>
          )}
        </SurfacePanel>
      </section>
    );
  }
  if (kind === "ADS_SHELF") {
    const features = Array.isArray(card.features) ? (card.features as string[]) : [];
    const prices = Array.isArray(card.prices) ? (card.prices as string[]) : [];
    return (
      <section className="ai-surface mt-3 max-w-xl" aria-label="تفاصيل موضع الإعلان" data-testid="ads-shelf-card" data-placement={String(card.placement ?? "")}>
        <SurfacePanel>
          <p className="flex items-center gap-1.5 text-sm font-bold">
            <Megaphone size={16} aria-hidden />
            {String(card.title ?? "موضع إعلاني")}
          </p>
          {typeof card.caption === "string" && <p className="mt-1 text-xs text-muted-foreground">{card.caption}</p>}
          {features.length > 0 && (
            <ul className="mt-2 list-inside list-disc space-y-1 text-xs text-muted-foreground">
              {features.map((feat, idx) => <li key={idx}>{feat}</li>)}
            </ul>
          )}
          {prices.length > 0 && (
            <p className="mt-2 text-xs font-semibold">الأسعار المعتمدة: {prices.join(" · ")}</p>
          )}
          {typeof card.note === "string" && <p className="mt-1 text-xs text-muted-foreground">{card.note}</p>}
        </SurfacePanel>
      </section>
    );
  }
  if (kind === "ADS_OPTIONS") {
    const items = Array.isArray(card.items)
      ? (card.items as { id: string; label: string; benefit: string; prices: string[]; forSale: boolean; note: string | null }[])
      : [];
    return (
      <section className="ai-surface mt-3 max-w-xl" aria-label="خيارات الترويج" data-testid="ads-advice-card">
        <SurfacePanel>
          <p className="flex items-center gap-1.5 text-sm font-bold">
            <Megaphone size={16} aria-hidden />
            {String(card.title ?? "خيارات الترويج المتاحة")}
          </p>
          {typeof card.note === "string" && <p className="mt-1 text-xs text-muted-foreground">{card.note}</p>}
          <ul className="mt-3 space-y-2">
            {items.map((item) => (
              <li key={item.id} className="rounded-lg bg-muted/40 p-2.5 text-xs" data-testid={`ads-option-${item.id}`}>
                <p className="text-sm font-semibold">{item.label}</p>
                <p className="mt-0.5 text-muted-foreground">{item.benefit}</p>
                {item.prices.length > 0 && <p className="mt-1 font-medium">{item.prices.join(" · ")}</p>}
                {item.note && <p className="mt-0.5 text-muted-foreground">{item.note}</p>}
              </li>
            ))}
          </ul>
        </SurfacePanel>
      </section>
    );
  }
  return null;
}

function AdsCampaignCardView({ card, send }: { card: Record<string, unknown>; send?: Send }) {
  const subject = (card.subject ?? {}) as { title?: string | null };
  const slot = (card.slot ?? {}) as { label?: string | null };
  const price = (card.price ?? null) as { totalMinor?: number; currencyCode?: string } | null;
  const budget = (card.budget ?? {}) as { status?: string; availableMinor?: number; shortfallMinor?: number; reason?: string };
  const allowed = Array.isArray(card.allowedActions) ? (card.allowedActions as string[]) : [];
  const missing = Array.isArray(card.missing) ? (card.missing as string[]) : [];
  const stage = String(card.stage ?? "");
  const state = String(card.state ?? "");
  const payment = (card.payment ?? {}) as { state?: string; checkoutUrl?: string; message?: string };
  const paid = payment.state === "VERIFIED" || payment.state === "WALLET_CHARGED";
  // Paying prepares, reviews and records the campaign on the server, so the seller has one button.
  const pays = allowed.includes("PAY_PROVIDER") && !payment.checkoutUrl && !paid;
  const priceLabel =
    price && typeof price.totalMinor === "number" && typeof price.currencyCode === "string"
      ? `${minorToDecimal(price.totalMinor, price.currencyCode)} ${price.currencyCode}`
      : null;
  return (
    <section className="ai-surface mt-3 max-w-xl" aria-label="إعداد حملة إعلانية" data-testid="ads-campaign-card" data-stage={stage} data-state={state}>
      <SurfacePanel>
        <p className="flex items-center gap-1.5 text-sm font-bold">
          <Megaphone size={16} aria-hidden />
          {typeof card.title === "string" ? card.title : "حملة إعلانية"}
        </p>
        <div className="mt-3">
          <FactList
            rows={factRows(
              ([
                subject.title ? ["العنصر", subject.title] : null,
                slot.label ? ["الموضع", slot.label] : null,
                typeof card.days === "number" ? ["المدة", days(card.days)] : null,
                priceLabel ? ["التكلفة المعتمدة", <span key="p" className="num">{priceLabel}</span>] : null,
                paid || pays || payment.checkoutUrl ? null : budget.status === "SUFFICIENT" && typeof budget.availableMinor === "number" && price?.currencyCode
                  ? ["الرصيد المتاح", <span key="b" className="num">{minorToDecimal(budget.availableMinor, price.currencyCode)} {price.currencyCode}</span>]
                  : budget.status === "INSUFFICIENT" && typeof budget.shortfallMinor === "number" && price?.currencyCode
                    ? ["النقص في الرصيد", <span key="s" className="num text-destructive">{minorToDecimal(budget.shortfallMinor, price.currencyCode)} {price.currencyCode}</span>]
                    : null,
              ] as ([string, ReactNode] | null)[]).filter((row): row is [string, ReactNode] => row !== null),
            )}
          />
        </div>
        {missing.length > 0 && (
          <p className="mt-2 text-xs text-muted-foreground" data-testid="ads-campaign-missing">
            أكمل الاختيار في المحادثة لتحديد السعر النهائي من الكتالوج.
          </p>
        )}
        {payment.checkoutUrl && !paid && (
          <div className="mt-3"><EmbeddedPayment url={payment.checkoutUrl} start active={Boolean(send)} testId="ads-campaign-checkout" /></div>
        )}
        {paid && <p className="mt-3 flex items-center gap-1.5 text-sm font-bold" role="status" data-testid="ads-campaign-paid"><Check size={16} aria-hidden />تم الدفع</p>}
        {send && pays && (
          <div className="mt-3 space-y-2">
            <Button variant="primary" onClick={() => send("ادفع بالبطاقة")} data-testid="ads-campaign-pay">
              ادفع {priceLabel && <span className="num">{priceLabel}</span>} وابدأ الترويج
            </Button>
            <p className="text-xs text-muted-foreground">{payment.message}</p>
          </div>
        )}
        {send && !pays && !paid && !payment.checkoutUrl && (
          <div className="mt-3 flex flex-wrap gap-2">
            {allowed.includes("PREPARE") && stage !== "CREATIVE_DRAFT" && stage !== "CREATIVE_REVIEW" && (
              <Button size="sm" variant="secondary" onClick={() => send("جهز الإعلان")} data-testid="ads-campaign-prepare">
                تجهيز الإعلان
              </Button>
            )}
            {allowed.includes("REVIEW") && (
              <Button size="sm" variant="secondary" onClick={() => send("راجع الإعلان")} data-testid="ads-campaign-review">
                مراجعة الإعلان
              </Button>
            )}
            {allowed.includes("APPROVE") && (
              <Button size="sm" variant="primary" icon={<Check size={14} aria-hidden />} onClick={() => send("موافق")} data-testid="ads-campaign-approve">
                موافق واعتماد
              </Button>
            )}
          </div>
        )}
      </SurfacePanel>
    </section>
  );
}

/**
 * Promotion cards (Block E & Jassim Ads). Every action sends the same conversational command a seller
 * could type, so one server authority decides; nothing here sets a price or a status.
 */
export function PromotionSurface({
  promotion,
  adsCampaign,
  adsCard,
  active,
  onSend,
}: {
  promotion?: PromotionPayload;
  adsCampaign?: Record<string, unknown>;
  adsCard?: Record<string, unknown>;
  active: boolean;
  onSend?: Send;
}) {
  const send = active ? onSend : undefined;
  if (adsCard) return <AdsAuxiliaryCardView card={adsCard} send={send} />;
  if (adsCampaign) return <AdsCampaignCardView card={adsCampaign} send={send} />;
  if (!promotion) return null;
  if (promotion.view === "JASSIM_BIRD") return <BirdSurface card={promotion.jassimBird as BirdCardPayload} onSend={send} />;
  const { view } = promotion;
  const pending = promotion.action?.status === "PENDING";
  return (
    <section className="ai-surface mt-3 max-w-xl" aria-label="ترويج الإعلانات" data-testid={`promotion-surface-${view.toLowerCase()}`} data-view={view}>
      <SurfacePanel>
        <p className="flex items-center gap-1.5 text-sm font-bold">
          <Megaphone size={16} aria-hidden />
          {view === "PROMOTION_REVIEW"
            ? "مراجعة الترويج"
            : view === "MY_PROMOTIONS"
              ? "حملاتي"
              : view === "PROMOTION_DETAILS"
                ? "تفاصيل الحملة"
                : view === "PROMOTION_STATUS"
                  ? "حالة الترويج"
                  : "ترويج إعلان"}
        </p>
        {promotion.notice && (
          <p role="status" className="mt-2 break-words text-sm" data-testid="promotion-notice">
            {promotion.notice}
          </p>
        )}

        {view === "PROMOTION_OPTIONS" && promotion.step === "LISTING" && (
          <ol className="mt-2 space-y-2" data-testid="promotion-listings">
            {(promotion.listings ?? []).map((listing, index) => (
              <li key={listing.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/40 p-2.5" data-testid={`promotion-listing-${index + 1}`}>
                <p className="min-w-0 break-words text-sm font-semibold">
                  <span className="num text-muted-foreground">{index + 1}. </span>
                  {listing.title}
                </p>
                {listing.hasLivePromotion ? (
                  <span className="text-xs text-muted-foreground">لديه ترويج قائم</span>
                ) : (
                  send && (
                    <Button size="sm" variant="primary" onClick={() => send(conversationActionMessage("PROMOTE_LISTING", { position: index + 1 }))} aria-label={`ترويج ${listing.title}`}>
                      ترويج
                    </Button>
                  )
                )}
              </li>
            ))}
          </ol>
        )}

        {view === "PROMOTION_OPTIONS" && promotion.step === "PLAN" && (
          <>
            {promotion.listing && <p className="mt-2 break-words text-sm">الإعلان: {promotion.listing.title}</p>}
            <ul className="mt-2 space-y-2" data-testid="promotion-plans">
              {(promotion.plans ?? []).map((plan, index) => (
                <PlanRow key={plan.id} plan={plan} index={index} onChoose={send ? () => send(`الخيار ${index + 1}`) : undefined} />
              ))}
            </ul>
            <SimulationNote />
          </>
        )}

        {view === "PROMOTION_OPTIONS" && promotion.step === "INFO" && (
          <div className="mt-2 space-y-3" data-testid="promotion-plan-groups">
            {(promotion.planGroups ?? []).map((group) => (
              <div key={group.categoryId}>
                <p className="text-sm font-semibold">{group.categoryLabel}</p>
                <ul className="mt-1 space-y-2">
                  {group.plans.map((plan, index) => (
                    <PlanRow key={plan.id} plan={plan} index={index} />
                  ))}
                </ul>
              </div>
            ))}
            {!promotion.planGroups?.length && <p className="text-sm text-muted-foreground">لا توجد خطط ترويج مفعّلة في سوقك حاليًا.</p>}
            <SimulationNote />
          </div>
        )}

        {view === "PROMOTION_REVIEW" && promotion.review && (
          <div data-testid="promotion-review">
            <FactList
              rows={factRows([
                ["الإعلان", promotion.review.listingTitle],
                ["الخطة", promotion.review.plan.name],
                ["المكان", promotion.review.placementLabel],
                ["المدة", days(promotion.review.plan.durationDays)],
                ["السعر", <span key="price" className="num" data-testid="promotion-review-price">{promotion.review.plan.priceLabel}</span>],
                ["العملة", promotion.review.plan.currencyCode],
                ["البدء", promotion.review.startNote],
                ["الانتهاء", promotion.review.endNote],
                ["الشارة", `يظهر للمشترين مع شارة «${promotion.review.sponsoredLabel}»`],
              ])}
            />
            <SimulationNote />
            {pending && <PendingNotice>لم يُفعّل الترويج ولم يُدفع شيء — بانتظار تأكيدك.</PendingNotice>}
          </div>
        )}

        {promotion.promotion && (view === "PROMOTION_STATUS" || view === "PROMOTION_DETAILS" || view === "PROMOTION_REVIEW") && (
          <div data-testid="promotion-campaign">
            <CampaignFacts campaign={promotion.promotion} />
            {!pending && <CampaignActions campaign={promotion.promotion} send={send} />}
          </div>
        )}

        {view === "MY_PROMOTIONS" && (
          <ol className="mt-2 space-y-3" data-testid="my-promotions">
            {(promotion.promotions ?? []).map((campaign, index) => (
              <li key={campaign.id} className="rounded-lg bg-muted/40 p-2.5" data-testid={`my-promotion-${index + 1}`} data-status={campaign.effectiveStatus}>
                <p className="break-words text-sm font-semibold">
                  <span className="num text-muted-foreground">{index + 1}. </span>
                  {campaign.listingTitle}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {STATUS_LABELS[campaign.effectiveStatus] ?? campaign.effectiveStatus} · {days(campaign.durationDays)} ·{" "}
                  <span className="num">{campaign.priceLabel}</span> · حتى {day(campaign.expiresAt)}
                </p>
                <p className="mt-0.5 break-words text-xs">{campaign.servingNote}</p>
                <CampaignActions campaign={campaign} send={send} ordinal={index + 1} />
              </li>
            ))}
            {!promotion.promotions?.length && <li className="text-sm text-muted-foreground">لا توجد حملات.</li>}
          </ol>
        )}

        {promotion.action &&
          (pending && send ? (
            <div className="mt-3 flex flex-wrap gap-2">
              <Button size="sm" variant="gold" icon={<Check size={14} aria-hidden />} onClick={() => send("تأكيد")} data-testid="promotion-confirm">
                {promotion.action.type === "PURCHASE" ? "تأكيد والدفع التجريبي" : "تأكيد إلغاء الحملة"}
              </Button>
              <Button size="sm" variant="ghost" icon={<X size={14} aria-hidden />} onClick={() => send("إلغاء")} data-testid="promotion-cancel-review">
                {promotion.action.type === "PURCHASE" ? "إلغاء" : "تراجع"}
              </Button>
            </div>
          ) : (
            <p role="status" className="mt-2 text-sm text-muted-foreground" data-testid="promotion-action-status" data-status={promotion.action.status}>
              {promotion.action.statusLabel}
            </p>
          ))}
      </SurfacePanel>
    </section>
  );
}
