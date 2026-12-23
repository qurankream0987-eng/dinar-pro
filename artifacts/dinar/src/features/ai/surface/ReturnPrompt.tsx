import { useEffect, useState } from "react";
import { Button } from "@/ui/Button";

/**
 * «أكملت الشراء؟» (DINAR_CONNECT_BUY_WINDOW): after the buyer opened a store's own page in a separate
 * window, the card appears when they come back to Jassim. It records nothing: payment happened on the
 * store's site, and Jassim neither sees nor holds the money.
 */
export function useReturnPrompt() {
  const [armed, setArmed] = useState(false);
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const back = () => {
      if (document.visibilityState === "visible") {
        setShown(true);
        setArmed(false);
      }
    };
    // The opened window takes focus; the card shows on the next return to this tab.
    const timer = window.setTimeout(() => {
      window.addEventListener("focus", back);
      document.addEventListener("visibilitychange", back);
    }, 400);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [armed]);
  return { arm: () => { setShown(false); setArmed(true); }, shown, dismiss: () => setShown(false) };
}

export function ReturnPrompt({ store, onReopen, onDone }: { store: string; onReopen: () => void; onDone: () => void }) {
  const [done, setDone] = useState(false);
  if (done)
    return <p role="status" className="mt-2 text-xs text-muted-foreground" data-testid="return-prompt-done">تمام. الدفع تم على موقع {store}، وجاسم لا يستلم المال.</p>;
  return (
    <div className="mt-2 rounded-lg border border-border p-2 text-sm" role="group" aria-label="أكملت الشراء؟" data-testid="return-prompt">
      <p>أكملت الشراء من <span dir="auto">{store}</span>؟</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" size="sm" onClick={() => { setDone(true); onDone(); }} data-testid="return-prompt-yes">تم</Button>
        <Button type="button" size="sm" variant="secondary" onClick={onReopen} data-testid="return-prompt-reopen">لم أكمل، افتحه مجددًا</Button>
      </div>
    </div>
  );
}
