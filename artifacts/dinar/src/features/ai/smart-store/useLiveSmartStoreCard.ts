import { useCallback, useRef, useState } from "react";
import { SmartStoreCard, type CardEvent } from "@workspace/api-zod/smart-store-card";

/**
 * The card on screen only moves forward: a response carrying an older revision than the one shown
 * (a slow reply overtaken by a newer one) never replaces it.
 */
export function newerCard(shown: SmartStoreCard, incoming: SmartStoreCard): SmartStoreCard {
  return incoming.cardId === shown.cardId && incoming.revision >= shown.revision ? incoming : shown;
}

/**
 * Sends one event at a time to the server and always shows the server's card. A tap while an event is
 * in flight is not sent (the controls are disabled too); on a stale revision (409 with the current
 * card) the current card is shown and `stale` says why the tap did not apply.
 */
export function useLiveSmartStoreCard(initial: SmartStoreCard) {
  const [card, setCard] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const send = useCallback(async (event: CardEvent) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setStale(false);
    try {
      const response = await fetch(`/api/smart-store/cards/${encodeURIComponent(event.cardId)}/events`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(event) });
      const body = (await response.json().catch(() => ({}))) as { card?: unknown; error?: string; stale?: boolean; priceChanged?: boolean };
      const parsed = SmartStoreCard.safeParse(body.card);
      if (parsed.success) setCard((shown) => newerCard(shown, parsed.data));
      if (response.status === 409 && parsed.success) setStale(body.stale === true);
      else if (!response.ok) setError(body.error ?? "تعذر تحديث البطاقة الآن.");
    } catch {
      setError("تعذر الاتصال الآن. حاول مرة أخرى.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, []);
  return { card, busy, stale, error, send };
}
