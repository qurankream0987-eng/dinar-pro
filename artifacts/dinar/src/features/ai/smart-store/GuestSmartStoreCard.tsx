import { useCallback, useEffect, useRef, useState } from "react";
import { SmartStoreCard, type CardEvent } from "@workspace/api-zod/smart-store-card";
import { SmartStoreCardView } from "./SmartStoreCardView";
import { newerCard } from "./useLiveSmartStoreCard";

export type GuestCardSource = { listingIds: string[]; understood?: string[] };

/**
 * Guest-first (G3): the same smart store card for a guest. Nothing is stored: every tap is replayed by
 * the server on a card rebuilt from live listings (POST /smart-store/guest-cards), so prices,
 * availability and the estimated total are always the server's. Adding to a cart belongs to an
 * account: the conversation asks for one (dinar:guest-add) and resumes as a review after sign-in.
 */
export function GuestSmartStoreCard({ source }: { source: GuestCardSource }) {
  const [cardId] = useState(() => crypto.randomUUID());
  const taps = useRef<Record<string, unknown>[]>([]);
  const inFlight = useRef(false);
  const [card, setCard] = useState<SmartStoreCard | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(
    async (events: Record<string, unknown>[]) => {
      const response = await fetch("/api/smart-store/guest-cards", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ cardId, listingIds: source.listingIds.slice(0, 8), understood: source.understood ?? [], events }),
      });
      const body = (await response.json().catch(() => ({}))) as { card?: unknown; error?: string };
      const parsed = SmartStoreCard.safeParse(body.card);
      if (!response.ok || !parsed.success) throw new Error(body.error ?? "تعذر تحديث البطاقة الآن.");
      return parsed.data;
    },
    [cardId, source.listingIds, source.understood],
  );

  useEffect(() => {
    let stopped = false;
    load([])
      .then((first) => { if (!stopped) setCard(first); })
      .catch(() => undefined);
    return () => { stopped = true; };
  }, [load]);

  const send = useCallback(
    async (event: CardEvent) => {
      if (!card || inFlight.current || event.type === "FAVORITE" || event.type === "SHARE") return;
      if (event.type === "PRIMARY_ACTION") {
        const detail = card.sections.find((section) => section.kind === "PRODUCT_DETAIL") as { productId?: string; title?: string } | undefined;
        const grid = card.sections.find((section) => section.kind === "PRODUCT_GRID") as { products?: { id: string; title?: string; selected?: boolean }[] } | undefined;
        const chosen = detail?.productId ? { id: detail.productId, title: detail.title } : grid?.products?.find((product) => product.selected);
        if (chosen) window.dispatchEvent(new CustomEvent("dinar:guest-add", { cancelable: true, detail: { listingId: chosen.id, title: chosen.title } }));
        else setError("اختر منتجًا أولًا.");
        return;
      }
      const { cardId: _cardId, revision: _revision, ...tap } = event as CardEvent & { revision?: number };
      const next = [...taps.current, tap as Record<string, unknown>].slice(-30);
      inFlight.current = true;
      setBusy(true);
      setError("");
      try {
        const updated = await load(next);
        taps.current = next;
        setCard((shown) => (shown ? newerCard(shown, updated) : updated));
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "تعذر تحديث البطاقة الآن.");
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [card, load],
  );

  return card ? <SmartStoreCardView card={card} onEvent={send} busy={busy} stale={false} error={error || undefined} /> : null;
}
