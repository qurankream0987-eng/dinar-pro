import { useCallback, useEffect, useRef, useState } from "react";

/** An ad is seen when at least half of it has been on the screen for one second. */
const HALF = 0.5;
const SEEN_MS = 1_000;
/** The server counts one view of an ad in one space per half hour; asking sooner changes nothing. */
const AGAIN_MS = 30 * 60_000;

/**
 * Calls `report` once the ad under the returned ref has really been seen: visible, in the open tab, for a
 * second. `key` names the ad now in that place, so in a carousel each ad is seen only in its own turn.
 */
export function useAdSeen(key: string | undefined, report: () => void) {
  const [element, setElement] = useState<HTMLElement | null>(null);
  const latest = useRef(report);
  latest.current = report;
  const last = useRef(new Map<string, number>());
  useEffect(() => {
    if (!key || !element || typeof IntersectionObserver === "undefined") return;
    let onScreen = false;
    let timer: number | undefined;
    const update = () => {
      window.clearTimeout(timer);
      if (!onScreen || document.visibilityState !== "visible") return;
      const wait = Math.max(SEEN_MS, (last.current.get(key) ?? -AGAIN_MS) + AGAIN_MS - performance.now());
      timer = window.setTimeout(() => {
        last.current.set(key, performance.now());
        latest.current();
        update();
      }, wait);
    };
    const observer = new IntersectionObserver(([entry]) => {
      onScreen = Boolean(entry?.isIntersecting && entry.intersectionRatio >= HALF);
      update();
    }, { threshold: [0, HALF] });
    observer.observe(element);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, [key, element]);
  return useCallback((node: HTMLElement | null) => setElement(node), []);
}

const send = (path: string, body: unknown) =>
  void fetch(path, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(() => undefined);

/** A display ad (banner, sidebar, line above the conversation). The server checks the campaign and counts. */
export const reportAdSeen = (slot: string, card: { promotionId?: string; kind?: "LISTING" | "STORE" }) => {
  if (card.promotionId) send("/api/ads/placements/impression", { slot, promotionId: card.promotionId, kind: card.kind ?? "LISTING" });
};

/** A paid result or suggestion in the conversation, named only by the server's own signed token. */
export const reportPaidResultSeen = (token: string) => send("/api/commercial/attribution", { token, event: "IMPRESSION" });

/** A paid result was opened, or its buy button pressed: the click its order is traced to. */
export const reportPaidResultOpened = (listing: { isSponsored?: boolean; sponsoredToken?: string }) => {
  if (listing.isSponsored && listing.sponsoredToken) send("/api/commercial/attribution", { token: listing.sponsoredToken, event: "DETAIL_OPENED" });
};

/** Lies over a paid result, without taking space or touches, and counts it once it has been seen. */
export function PaidResultSeen({ id, token }: { id: string; token: string }) {
  const seen = useAdSeen(id, () => reportPaidResultSeen(token));
  return <span ref={seen} aria-hidden className="pointer-events-none absolute inset-0" />;
}
