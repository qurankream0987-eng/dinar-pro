import { useEffect, useState } from "react";
import { SmartStoreCard } from "@workspace/api-zod/smart-store-card";
import { SmartStoreCardView } from "./SmartStoreCardView";
import { useLiveSmartStoreCard } from "./useLiveSmartStoreCard";
import { CardContinuitySlot, resolveCardContinuityKey } from "../surface/card-continuity";

const STORE_STATUS_LABELS: Record<SmartStoreCard["status"], string> = {
  READY: "جاهز",
  LOADING: "جاري التحديث",
  STALE: "تحتاج تحديثًا",
  UNAVAILABLE: "غير متاح",
  ERROR: "تعذر التحميل",
};

function Live({ initial }: { initial: SmartStoreCard }) {
  const live = useLiveSmartStoreCard(initial);
  const cardKey = resolveCardContinuityKey({ cardId: live.card.cardId });
  return (
    <CardContinuitySlot
      cardKey={cardKey}
      label={live.card.store.name}
      statusLabel={STORE_STATUS_LABELS[live.card.status]}
      tone={live.card.status === "ERROR" ? "DANGER" : live.card.status === "STALE" ? "WARNING" : "GOLD"}
      preserveMounted
    >
      <SmartStoreCardView card={live.card} onEvent={live.send} busy={live.busy} />
      {live.error && <p role="alert" className="mt-1 text-xs">{live.error}</p>}
    </CardContinuitySlot>
  );
}

/** The server's smart store card for one assistant reply, if it issued one. Absent card: nothing shown. */
export function MessageSmartStoreCard({ messageId }: { messageId: string }) {
  const [card, setCard] = useState<SmartStoreCard | null>(null);
  useEffect(() => {
    let stopped = false;
    fetch(`/api/smart-store/cards?messageId=${encodeURIComponent(messageId)}`, { credentials: "include" })
      .then((response) => (response.ok ? response.json() : null))
      .then((body: { card?: unknown } | null) => {
        const parsed = SmartStoreCard.safeParse(body?.card);
        if (!stopped && parsed.success) setCard(parsed.data);
      })
      .catch(() => undefined);
    return () => {
      stopped = true;
    };
  }, [messageId]);
  return card ? <Live key={card.cardId} initial={card} /> : null;
}
