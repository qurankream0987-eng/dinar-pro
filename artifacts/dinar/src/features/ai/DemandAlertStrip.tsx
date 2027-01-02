import { useState } from "react";
import { BellRing, X } from "lucide-react";
import { useListDemandRequestMatches } from "@workspace/api-client-react";

type Match = { id: string; title: string; price: string | null; currency: string; status: string; sponsored?: boolean; source?: "ALERT" | "SEARCH" };
const HIDDEN_KEY = "jassim-alerts-hidden";
const hiddenIds = () => {
  try { return new Set(JSON.parse(window.sessionStorage.getItem(HIDDEN_KEY) ?? "[]") as string[]); } catch { return new Set<string>(); }
};

/**
 * «نبّهني إذا توفر» was answered: one line for the products that matched and were not opened yet.
 * Opening asks Jassim for «تنبيهاتي», which shows the product cards and marks the alerts seen.
 * A product that appeared after a search found nothing is told the same way, in its own words.
 * Hiding lasts for this browser session only; the alert itself stays in «تنبيهاتي».
 */
export function DemandAlertStrip({ onOpen, busy }: { onOpen: (message: string) => void; busy: boolean }) {
  const [hidden, setHidden] = useState(hiddenIds);
  const matches = useListDemandRequestMatches({ query: { staleTime: 30_000, refetchInterval: 120_000 } as never });
  const fresh = (((matches.data as { matches?: Match[] } | undefined)?.matches) ?? []).filter((match) => match.status === "UNREAD" && !hidden.has(match.id));
  const first = fresh[0];
  if (!first) return null;
  const searched = fresh.some((match) => match.source === "SEARCH");
  const hide = () => {
    const next = new Set([...hidden, ...fresh.map((match) => match.id)]);
    try { window.sessionStorage.setItem(HIDDEN_KEY, JSON.stringify([...next])); } catch { /* Hidden until the page reloads. */ }
    setHidden(next);
  };
  return (
    <aside aria-label="تنبيه: توفر ما طلبته" data-testid="demand-alert-strip" className="mx-auto mb-2 flex w-[calc(100%-1.5rem)] max-w-3xl items-center gap-3 rounded-2xl border border-border bg-card p-3 text-start text-card-foreground">
      <BellRing size={20} className="shrink-0 text-primary" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{fresh.length === 1 ? searched ? "ظهر ما بحثت عنه" : "توفر ما طلبته" : `توفرت ${fresh.length} عروض لما ${searched ? "بحثت عنه" : "طلبته"}`}</p>
        <p className="text-xs leading-5 text-muted-foreground">{first.sponsored !== false && <><span className="font-semibold">ممول</span> · </>}{first.title.slice(0, 60)}{first.price ? ` · ${first.price} ${first.currency}` : ""}</p>
      </div>
      <button type="button" disabled={busy} onClick={() => { hide(); onOpen("تنبيهاتي"); }} data-testid="demand-alert-open" className="min-h-11 shrink-0 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-60">
        افتحه
      </button>
      <button type="button" aria-label="إخفاء التنبيه" onClick={hide} data-testid="demand-alert-hide" className="grid h-11 w-8 shrink-0 place-items-center text-muted-foreground">
        <X size={16} aria-hidden />
      </button>
    </aside>
  );
}
