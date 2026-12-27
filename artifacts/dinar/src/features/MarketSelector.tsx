import React, { createContext, lazy, memo, Suspense, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useAccount } from "@/account/Account";
import { cn } from "@/lib/utils";
import { Flag } from "@/ui/Media";
import { DEFAULT_MARKET } from "@workspace/global";

const MarketSheetDialog = lazy(() => import("./MarketSheetDialog"));

const DEFAULT_MARKET_NAME_AR: Record<string, string> = {
  KW: "الكويت",
  IQ: "العراق",
  JO: "الأردن",
  SA: "السعودية",
  AE: "الإمارات",
};

const Ctx = createContext<{ open: () => void }>({ open: () => {} });
export const useMarketSheet = () => useContext(Ctx);

/** Small, honest market status pill: shown ONLY for PRE_LEGAL markets; renders nothing for FULL markets. */
export function MarketOperationBadge({ className }: { className?: string }) {
  const { market } = useAccount();
  if (market?.operationMode !== "PRE_LEGAL") return null;
  return (
    <span
      data-testid="badge-market-pre-legal"
      className={cn(
        "inline-flex items-center rounded-full border border-amber-500/35 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-300",
        className,
      )}
    >
      تشغيل تقني — الدفع نقدًا فقط
    </span>
  );
}

export function MarketSheetProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [hasOpened, setHasOpened] = useState(false);
  const openSheet = useCallback(() => {
    setHasOpened(true);
    setOpen(true);
  }, []);
  const ctxValue = useMemo(() => ({ open: openSheet }), [openSheet]);
  return (
    <Ctx.Provider value={ctxValue}>
      {children}
      {(hasOpened || open) && (
        <Suspense fallback={null}>
          <MarketSheetDialog open={open} onOpenChange={setOpen} />
        </Suspense>
      )}
    </Ctx.Provider>
  );
}

/** Compact market indicator for the top bar. */
export const MarketChip = memo(function MarketChip({
  className,
  testId = "button-market",
  compact = false,
}: {
  className?: string;
  testId?: string;
  compact?: boolean;
}) {
  const { market, markets, marketsFailed, loading } = useAccount();
  const { open } = useMarketSheet();
  const reading = loading || (!markets.length && !marketsFailed);
  const marketName =
    market?.countryNameAr ?? (reading ? "السوق" : undefined) ?? DEFAULT_MARKET_NAME_AR[DEFAULT_MARKET] ?? DEFAULT_MARKET;
  return (
    <button
      type="button"
      onClick={open}
      data-testid={testId}
      aria-label={`السوق الحالي: ${marketName}. تغيير السوق`}
      title={compact ? `السوق الحالي: ${marketName}` : undefined}
      className={cn(
        "pressable inline-flex items-center border border-border bg-card text-sm font-semibold text-foreground hover:border-border-strong",
        compact
          ? "h-11 w-11 justify-center gap-0 rounded-2xl p-0"
          : "h-9 gap-1.5 rounded-full ps-2.5 pe-2",
        className,
      )}
    >
      <Flag code={market?.countryCode ?? DEFAULT_MARKET} size={18} />
      {!compact && (
        <>
          <span className="market-name max-w-28 truncate">{marketName}</span>
          <ChevronDown size={15} className="text-muted-foreground" aria-hidden />
        </>
      )}
    </button>
  );
});
