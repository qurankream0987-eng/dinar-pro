import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { api } from "@/account/Account";
import { Button } from "@/ui/Button";
import { previewPrice } from "./StoreLinkCard";

/**
 * «متاجر بانتظار المراجعة» (DINAR_CONNECT_PUBLIC_PREVIEW): an admin's quick look at a store linked
 * without verification. One tap lists it for buyers (unverified) or rejects it; the server re-checks
 * the admin, the market and that the snapshot is the one shown here.
 */
export type PublicCatalogReview = {
  catalogId: string;
  hostname: string;
  pageUrl: string;
  ownerName: string;
  itemCount: number;
  snapshotDigest: string;
  observedAt: string;
  items: { title: string; price: { amountMinor: number; currency: string; minorUnitScale: number } | null; url: string }[];
};

export function isPublicCatalogReview(value: unknown): value is PublicCatalogReview {
  const row = value as PublicCatalogReview | undefined;
  return Boolean(row && typeof row.catalogId === "string" && typeof row.hostname === "string" && typeof row.snapshotDigest === "string" && Array.isArray(row.items));
}

const httpsOn = (url: string, hostname: string) => {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && parsed.hostname === hostname ? parsed.toString() : null;
  } catch {
    return null;
  }
};

export function PublicCatalogReviewCard({ review, active }: { review: PublicCatalogReview; active: boolean }) {
  const [state, setState] = useState<"IDLE" | "BUSY" | "LISTED" | "REJECTED" | "FAILED">("IDLE");
  const [notice, setNotice] = useState("");
  const decide = async (decision: "LIST" | "REJECT") => {
    if (state === "BUSY") return;
    setState("BUSY");
    try {
      await api(`/admin/connect/public-catalogs/${encodeURIComponent(review.catalogId)}/review`, "POST", { decision, expectedDigest: review.snapshotDigest });
      setState(decision === "LIST" ? "LISTED" : "REJECTED");
    } catch (error) {
      setNotice((error as Error).message || "تعذر حفظ القرار");
      setState("FAILED");
    }
  };
  const site = httpsOn(review.pageUrl, review.hostname);
  return (
    <section className="ai-surface max-w-xl rounded-xl border border-border bg-card p-3 text-sm" aria-label={`مراجعة ${review.hostname}`} data-testid="public-catalog-review" data-state={state}>
      <p className="font-semibold"><span dir="ltr">{review.hostname}</span> <span className="text-xs font-normal text-muted-foreground">— {review.ownerName} · {review.itemCount.toLocaleString("ar-u-nu-latn")} منتج</span></p>
      {site && (
        <a href={site} target="_blank" rel="noopener noreferrer nofollow" className="mt-1 inline-flex items-center gap-1 text-xs underline">
          افتح الموقع <ExternalLink size={12} aria-hidden />
        </a>
      )}
      <ul className="mt-2 space-y-0.5 text-xs">
        {review.items.map((item, index) => {
          const url = httpsOn(item.url, review.hostname);
          return (
            <li key={index} className="flex justify-between gap-2">
              {url ? <a href={url} target="_blank" rel="noopener noreferrer nofollow" className="truncate underline">{item.title}</a> : <span className="truncate">{item.title}</span>}
              <span className="shrink-0 text-muted-foreground">{previewPrice(item.price)}</span>
            </li>
          );
        })}
      </ul>
      {state === "LISTED" && <p role="status" className="mt-2 text-xs">ظاهر للمشترين الآن كمتجر غير موثّق.</p>}
      {state === "REJECTED" && <p role="status" className="mt-2 text-xs">رُفض؛ لن يظهر للمشترين.</p>}
      {state === "FAILED" && <p role="alert" className="mt-2 text-xs text-destructive">{notice}</p>}
      {(state === "IDLE" || state === "BUSY" || state === "FAILED") && (
        <div className="mt-2 flex gap-2">
          <Button type="button" disabled={!active || state === "BUSY"} onClick={() => decide("LIST")} data-testid="public-catalog-list">اعرض للمشترين</Button>
          <Button type="button" variant="secondary" disabled={!active || state === "BUSY"} onClick={() => decide("REJECT")} data-testid="public-catalog-reject">ارفض</Button>
        </div>
      )}
    </section>
  );
}
