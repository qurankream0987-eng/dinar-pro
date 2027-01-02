import { useEffect, useRef, useState } from "react";
import { api } from "@/account/Account";
import { friendlyError } from "@/lib/errors";
import { Button } from "@/ui/Button";
import type { CommercialPayload } from "./commercial-types";
import { SavedCardRow, SaveCard } from "./SavedCard";
import { EmbeddedPayment, rememberCheckout, rememberedCheckout } from "./EmbeddedPayment";

type Extras = NonNullable<NonNullable<CommercialPayload["usage"]>["extras"]>;

/** Published listings left this month, what remains of a top-up, and what can be bought. Prices come from the server. */
export function PaidExtras({ extras, active, onSend, cardId }: { extras: Extras; active: boolean; cardId?: string; onSend?: (text: string) => void }) {
  const [busy, setBusy] = useState<string>();
  const keyOf = (product: string) => cardId && `${cardId}:${product}`;
  // Each offer keeps its own payment: buying the second does not hide that the first was paid.
  const [pages, setPages] = useState<Record<string, { url: string; start: boolean }>>(() => Object.fromEntries(extras.offers.flatMap(({ product }) => { const url = rememberedCheckout(keyOf(product)); return url ? [[product, { url, start: false }]] : []; })));
  const [error, setError] = useState("");
  const open = async (product: string) => {
    setBusy(product);
    setError("");
    try {
      const started = await api("/account/extras/checkout", "POST", { product });
      if (!String(started.checkoutUrl).startsWith("https://")) throw new Error("تعذر فتح صفحة الدفع الآن.");
      rememberCheckout(keyOf(product), started.checkoutUrl);
      setPages((all) => ({ ...all, [product]: { url: started.checkoutUrl, start: true } }));
    } catch (cause) {
      setError(friendlyError(cause, "تعذر فتح صفحة الدفع الآن."));
    } finally {
      setBusy(undefined);
    }
  };
  // «خلصت إعلاناتي» with a saved card: the extra asked for is prepared at once, and only the yes to its price is left.
  const prepared = useRef(false);
  const focus = active && extras.card?.label && extras.focus && !pages[extras.focus] ? extras.focus : undefined;
  useEffect(() => {
    if (!focus || prepared.current) return;
    prepared.current = true;
    void open(focus);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus]);
  return (
    <section className="mt-3 space-y-3 rounded-lg border border-border p-3" aria-label="الإعلانات والإضافات" data-testid="paid-extras">
      {extras.listings && <p>إعلاناتك هذا الشهر: متبقٍ <bdi className="font-semibold tabular-nums">{extras.listings.left}</bdi>. حد باقتك <bdi className="tabular-nums">{extras.listings.limit}</bdi>، ومنتجات Connect والمستوردة من PDF لا تُحسب.</p>}
      {extras.topupLeft && <p>متبقٍ من الشحن: {extras.topupLeft}.</p>}
      {extras.offers.map((offer) => (
        <div key={offer.product} className="space-y-2 border-t border-border pt-3" data-testid={`extra-${offer.product}`}>
          <p className="font-semibold">{offer.title}: {offer.priceLabel}</p>
          <p className="text-sm text-muted-foreground">{offer.includes}. {offer.validity}. دفعة واحدة لا تتجدد.</p>
          {pages[offer.product]
            ? <EmbeddedPayment key={pages[offer.product]!.url} url={pages[offer.product]!.url} start={pages[offer.product]!.start} active={active} />
            : active && <Button size="sm" variant="gold" disabled={Boolean(busy)} onClick={() => void open(offer.product)}>{busy === offer.product ? "جارٍ فتح الدفع…" : offer.product === "VOICE_TOPUP" ? "اشترِ الباقة" : "اشترِ الآن"}</Button>}
        </div>
      ))}
      {extras.suggestion && <div className="space-y-2 border-t border-border pt-3"><p>{extras.suggestion}</p>{active && onSend && <Button size="sm" onClick={() => onSend("اشترك في Pro")}>اشترك في Pro</Button>}</div>}
      {extras.upgrades && extras.upgrades.length > 0 && active && onSend && <div className="flex flex-wrap gap-2 border-t border-border pt-3">{extras.upgrades.map((plan) => <Button key={plan} size="sm" variant="secondary" onClick={() => onSend(`اشترك في ${plan}`)} data-testid={`usage-upgrade-${plan}`}>اشترك في {plan}</Button>)}</div>}
      {extras.card?.label && <SavedCardRow label={extras.card.label} active={active} />}
      {active && extras.card && !extras.card.label && !Object.keys(pages).length && <div className="border-t border-border pt-3"><SaveCard /></div>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </section>
  );
}

export type QuotaOffer = { offers: Extras["offers"]; upgrades: string[] };
export const isQuotaOffer = (value: unknown): value is QuotaOffer =>
  Boolean(value && typeof value === "object" && Array.isArray((value as QuotaOffer).offers) && Array.isArray((value as QuotaOffer).upgrades));

/** Shown when an allowance ends: the top-up to buy, and the plans above the account's own. */
export function QuotaOfferCard({ offer, active, onSend, cardId }: { offer: QuotaOffer; active: boolean; cardId?: string; onSend?: (text: string) => void }) {
  if (!offer.offers.length && !offer.upgrades.length) return null;
  return (
    <div className="max-w-xl" data-testid="quota-offer">
      {offer.offers.length > 0 && <PaidExtras extras={{ offers: offer.offers }} active={active} onSend={onSend} cardId={cardId} />}
      {offer.upgrades.length > 0 && active && onSend && (
        <div className="mt-3 flex flex-wrap gap-2">
          {offer.upgrades.map((plan) => <Button key={plan} size="sm" variant={offer.offers.length ? "secondary" : "gold"} onClick={() => onSend(`اشترك في ${plan}`)} data-testid={`quota-upgrade-${plan}`}>اشترك في {plan}</Button>)}
        </div>
      )}
    </div>
  );
}

const QUOTA_ENDED = "jassim-quota-ended";
/** Tells the composer that a voice request was refused because the plan's allowance ended. */
export function noteQuotaEnded(cause: unknown) {
  const error = cause as { code?: unknown; data?: { code?: unknown } } | undefined;
  if ([error?.code, error?.data?.code].some((code) => code === "PLAN_LIMIT" || code === "USER_ALLOWANCE_EXHAUSTED")) window.dispatchEvent(new Event(QUOTA_ENDED));
}

/** Above the composer after a refused call or voice message. */
export function VoiceQuotaOffer({ onSend }: { onSend: (text: string) => void }) {
  const [offer, setOffer] = useState<QuotaOffer>();
  useEffect(() => {
    const show = () => void api("/account/quota-offer").then((value) => { if (isQuotaOffer(value)) setOffer(value); }, () => undefined);
    window.addEventListener(QUOTA_ENDED, show);
    return () => window.removeEventListener(QUOTA_ENDED, show);
  }, []);
  if (!offer || (!offer.offers.length && !offer.upgrades.length)) return null;
  return (
    <div className="basis-full px-3 pb-3">
      <QuotaOfferCard offer={offer} active onSend={(text) => { setOffer(undefined); onSend(text); }} />
      <Button size="sm" variant="ghost" onClick={() => setOffer(undefined)}>ليس الآن</Button>
    </div>
  );
}
