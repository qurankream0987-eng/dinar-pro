import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

/**
 * One line above the conversation for everything that waits for this person (an offer, an order, a delivery,
 * an alert): the first in order of urgency is shown, the rest wait behind «+N» and open with one tap.
 */
export function NoticeSlot({ all, onAll, also, onCount, children }: {
  all: boolean;
  onAll: (all: boolean) => void;
  /** Lines waiting elsewhere (the updates above the composer), opened by the same button. */
  also: number;
  onCount: (count: number) => void;
  children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(0);
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    // Each line decides by itself whether it has something to say; what is counted is what is there.
    const read = () => setCount([...node.children].filter((child) => child.tagName === "ASIDE").length);
    read();
    const watch = new MutationObserver(read);
    watch.observe(node, { childList: true });
    return () => watch.disconnect();
  }, []);
  useEffect(() => { onCount(count); return () => onCount(0); }, [count]);
  const more = count ? count - 1 + also : 0;
  useEffect(() => { if (all && !more) onAll(false); }, [all, more]);
  return (
    <div className="ai-notices" data-testid="notice-slot" data-all={all || undefined} hidden={!count}>
      <div ref={list} className="ai-notices__list">{children}</div>
      {more > 0 && (
        <button type="button" className="ai-notices__more" aria-expanded={all} aria-label={all ? "أظهر الأهم فقط" : `${more} تنبيهات أخرى`} onClick={() => onAll(!all)} data-testid="notice-more">
          {all ? "أقل" : <span dir="ltr" className="num">+{more}</span>}
        </button>
      )}
    </div>
  );
}

/**
 * The bird waits for its turn: it comes when nothing else holds the top of the screen, and once out it stays
 * until it leaves by itself, so an open round is never taken away.
 */
export function BirdTurn({ ready, after, children }: { ready: boolean; after: number; children: ReactNode }) {
  const [out, setOut] = useState(false);
  useEffect(() => {
    if (out || !ready) return;
    const timer = window.setTimeout(() => setOut(true), after);
    return () => window.clearTimeout(timer);
  }, [out, ready, after]);
  return out ? <>{children}</> : null;
}
