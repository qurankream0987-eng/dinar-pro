import { useState } from "react";
import { api } from "@/account/Account";
import { friendlyError } from "@/lib/errors";
import { Button } from "@/ui/Button";
import type { CommercialPayload } from "./commercial-types";

type Extras = NonNullable<NonNullable<CommercialPayload["usage"]>["extras"]>;

/** Published listings left this month, what remains of a top-up, and what can be bought. Prices come from the server. */
export function PaidExtras({ extras, active, onSend }: { extras: Extras; active: boolean; onSend?: (text: string) => void }) {
  const [busy, setBusy] = useState<string>();
  const [page, setPage] = useState<{ product: string; url: string; provider: string }>();
  const [error, setError] = useState("");
  const open = async (product: string) => {
    setBusy(product);
    setError("");
    try {
      const started = await api("/account/extras/checkout", "POST", { product });
      if (!String(started.checkoutUrl).startsWith("https://")) throw new Error("تعذر فتح صفحة الدفع الآن.");
      setPage({ product, url: started.checkoutUrl, provider: started.providerName });
    } catch (cause) {
      setError(friendlyError(cause, "تعذر فتح صفحة الدفع الآن."));
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <section className="mt-3 space-y-3 rounded-lg border border-border p-3" aria-label="الإعلانات والإضافات" data-testid="paid-extras">
      {extras.listings && <p>إعلاناتك هذا الشهر: متبقٍ <bdi className="font-semibold tabular-nums">{extras.listings.left}</bdi>. حد باقتك <bdi className="tabular-nums">{extras.listings.limit}</bdi>، ومنتجات Connect والمستوردة من PDF لا تُحسب.</p>}
      {extras.topupLeft && <p>متبقٍ من الشحن: {extras.topupLeft}.</p>}
      {extras.offers.map((offer) => (
        <div key={offer.product} className="space-y-2 border-t border-border pt-3" data-testid={`extra-${offer.product}`}>
          <p className="font-semibold">{offer.title}: {offer.priceLabel}</p>
          <p className="text-sm text-muted-foreground">{offer.includes}. {offer.validity}. دفعة واحدة لا تتجدد.</p>
          {page?.product === offer.product
            ? <a className="inline-flex min-h-11 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground" href={page.url} target="_blank" rel="noopener noreferrer">أكمل الدفع عبر {page.provider}</a>
            : active && <Button size="sm" variant="secondary" disabled={Boolean(busy)} onClick={() => void open(offer.product)}>{busy === offer.product ? "جارٍ فتح الدفع…" : "شراء"}</Button>}
        </div>
      ))}
      {extras.suggestion && <div className="space-y-2 border-t border-border pt-3"><p>{extras.suggestion}</p>{active && onSend && <Button size="sm" onClick={() => onSend("اشترك في Pro")}>مراجعة Pro</Button>}</div>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </section>
  );
}
