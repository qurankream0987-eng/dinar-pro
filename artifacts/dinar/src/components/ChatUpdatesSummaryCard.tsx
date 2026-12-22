import { BellRing, Check } from "lucide-react";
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
 * Single in-chat summary card: "عندك N تحديثات" with quick buttons per update (PR N-3).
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
  if (!count || !items.length) return null;
  return (
    <div
      dir="rtl"
      role="region"
      aria-label="ملخص التحديثات"
      data-testid="chat-updates-summary-card"
      className="rounded-2xl border border-primary/25 bg-card/95 p-3 shadow-sm backdrop-blur space-y-2"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <BellRing className="h-4 w-4 text-primary" aria-hidden="true" />
          <p className="text-sm font-semibold text-foreground">{updatesHeading(count)}</p>
        </div>
        <button
          type="button"
          onClick={onDismissAll}
          className="inline-flex min-h-[36px] items-center gap-1 rounded-xl border border-border/70 px-2.5 text-[11px] font-medium text-muted-foreground hover:bg-muted"
        >
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
          تم الاطلاع
        </button>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {items.slice(0, 5).map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => onOpen(item, safeDeepLink(item.link))}
            className="min-h-[38px] rounded-xl border border-border/80 bg-background/80 px-2.5 py-1 text-right text-xs hover:bg-muted"
          >
            <span className="font-medium text-foreground">{item.title}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
