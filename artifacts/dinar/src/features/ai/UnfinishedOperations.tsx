import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, FilePenLine, ListChecks } from "lucide-react";
import { api } from "@/account/Account";

type Unfinished = { conversationId: string; kind: "LISTING_DRAFT" | "PENDING_REVIEW"; title: string };

/**
 * B1: returning to Jassim shows what the user left unfinished (read from the server, never from
 * the browser), so they continue in the same conversation instead of starting again. Opening it
 * only opens the conversation; nothing is confirmed or resumed by itself.
 */
export function UnfinishedOperations({ userId, onOpen }: { userId: string; onOpen: (conversationId: string) => void }) {
  const unfinished = useQuery<{ items: Unfinished[] }>({
    queryKey: ["ai-unfinished", userId],
    queryFn: () => api("/ai/unfinished"),
    staleTime: 0,
    refetchOnMount: "always",
    retry: false,
  });
  const items = unfinished.data?.items ?? [];
  if (!items.length) return null;
  return (
    <section className="mx-auto mb-3 w-full max-w-[640px] px-1" aria-label="عمليات لم تكتمل" data-testid="unfinished-operations">
      <p className="mb-1.5 px-1 text-xs font-semibold text-muted-foreground">لديك عملية لم تكتمل</p>
      <ul className="grid gap-2">
        {items.map((item) => (
          <li key={`${item.kind}-${item.conversationId}`}>
            <button
              type="button"
              onClick={() => onOpen(item.conversationId)}
              className="pressable flex w-full items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5 text-start text-sm"
              data-testid={`unfinished-${item.kind === "LISTING_DRAFT" ? "draft" : "review"}`}
            >
              {item.kind === "LISTING_DRAFT" ? <FilePenLine size={18} className="shrink-0 text-accent" aria-hidden /> : <ListChecks size={18} className="shrink-0 text-accent" aria-hidden />}
              <span className="min-w-0 flex-1">
                <strong className="block truncate">{item.kind === "LISTING_DRAFT" ? `مسودة إعلان: ${item.title}` : item.title}</strong>
                <span className="block text-xs text-muted-foreground">{item.kind === "LISTING_DRAFT" ? "لم تُنشر بعد — تابع من حيث توقفت" : "بانتظار تأكيدك"}</span>
              </span>
              <ArrowLeft size={16} className="shrink-0 text-muted-foreground" aria-hidden />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
