import { useState } from "react";
import { BellRing, Check, ChevronDown } from "lucide-react";
import { safeDeepLink } from "@workspace/global";

export type UnreadUpdateItem = {
  id: string;
  event: string;
  category: string;
  title: string;
  body: string;
  link: string;
  createdAt: string;
};

function updatesHeading(count: number): string {
  if (count === 1) return "عندك تحديث واحد";
  if (count === 2) return "عندك تحديثان";
  if (count <= 10) return `عندك ${count} تحديثات`;
  return `عندك ${count} تحديثًا`;
}

/**
 * Single in-chat summary card: one line with the newest update and what it is about; «عندك N تحديثات»
 * opens the others. It takes one row, so the conversation keeps the screen.
 */
export function ChatUpdatesSummaryCard({
  count,
  items,
  onOpen,
  onDismissAll,
}: {
  count: number;
  items: UnreadUpdateItem[];
  onOpen: (item: UnreadUpdateItem, safeLink: string) => void;
  onDismissAll: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const [latest, ...others] = items;
  if (!count || !latest) return null;
  const row = "min-h-11 min-w-0 rounded-xl px-2.5 text-start text-xs font-medium text-foreground hover:bg-muted";
  return (
    <div
      dir="rtl"
      role="region"
      aria-label="ملخص التحديثات"
      data-testid="chat-updates-summary-card"
      className="mx-auto w-full max-w-3xl rounded-2xl border border-primary/25 bg-card/95 px-2 shadow-sm backdrop-blur"
    >
      <div className="flex items-center gap-1">
        <BellRing className="ms-1 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <button type="button" className={`${row} flex-1 truncate`} onClick={() => onOpen(latest, safeDeepLink(latest.link))}>{latest.title}</button>
        {others.length > 0 && (
          <button type="button" className={`${row} inline-flex shrink-0 items-center gap-1 text-muted-foreground`} aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
            {updatesHeading(count)}
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded ? "rotate-180" : ""}`} aria-hidden="true" />
          </button>
        )}
        <button type="button" onClick={onDismissAll} aria-label="تم الاطلاع" title="تم الاطلاع" className="grid h-11 w-9 shrink-0 place-items-center rounded-xl text-muted-foreground hover:bg-muted">
          <Check className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
      {expanded && (
        <div className="flex max-h-44 flex-col overflow-y-auto border-t border-border/60 py-1">
          {others.slice(0, 4).map((item) => (
            <button key={item.id} type="button" className={`${row} truncate`} onClick={() => onOpen(item, safeDeepLink(item.link))}>{item.title}</button>
          ))}
        </div>
      )}
    </div>
  );
}
