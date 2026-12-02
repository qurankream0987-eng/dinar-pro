import React, { memo } from "react";
import { Ruler } from "lucide-react";

export interface SizeGuideRow {
  size: string;
  measurements: Record<string, string>;
}

export interface SizeGuideSheetProps {
  title?: string;
  columns: readonly string[];
  rows: readonly SizeGuideRow[];
  /** Honest note: Jassim never claims to know the user's body size without input. */
  note?: string;
  dir?: "rtl" | "ltr";
}

/**
 * SS04 — Authoritative Merchant Size Guide Table.
 * Renders only real merchant-supplied size measurements; never fabricates fit claims.
 */
export const SizeGuideSheet = memo(function SizeGuideSheet({
  title,
  columns,
  rows,
  note,
  dir = "rtl",
}: SizeGuideSheetProps) {
  const isEn = dir === "ltr";
  if (rows.length === 0) {
    return (
      <div
        data-testid="size-guide-unavailable"
        className="rounded-xl border border-border/70 bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
      >
        {isEn
          ? "No size chart has been provided by this store yet."
          : "لم يُضِف هذا المتجر جدول مقاسات موثّقاً بعد."}
      </div>
    );
  }

  return (
    <section
      dir={dir}
      data-testid="size-guide-sheet"
      aria-label={title ?? (isEn ? "Size Guide" : "دليل المقاسات")}
      className="space-y-2 rounded-xl border border-border/70 bg-background p-3 text-xs"
    >
      <div className="flex items-center gap-1.5 font-bold text-foreground">
        <Ruler size={14} aria-hidden="true" />
        <span>{title ?? (isEn ? "Store Size Guide" : "دليل مقاسات المتجر")}</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-start text-xs">
          <thead>
            <tr className="border-b border-border/70 text-muted-foreground">
              <th className="py-1.5 pe-3 font-semibold">{isEn ? "Size" : "المقاس"}</th>
              {columns.map((col) => (
                <th key={col} className="py-1.5 pe-3 font-semibold">
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.size} className="border-b border-border/40 last:border-0">
                <td className="py-1.5 pe-3 font-bold text-foreground">{row.size}</td>
                {columns.map((col) => (
                  <td key={col} className="py-1.5 pe-3 tabular-nums text-muted-foreground">
                    <bdi dir="ltr">{row.measurements[col] ?? "—"}</bdi>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted-foreground">
        {note ??
          (isEn
            ? "Measurements are provided by the merchant. Jassim does not guess your body measurements."
            : "القياسات واردة من المتجر نفسه؛ لا يخمن جاسم مقاس جسمك دون إدخالك.")}
      </p>
    </section>
  );
});
