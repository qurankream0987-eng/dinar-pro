import { useEffect, useRef, useState } from "react";
import { Button } from "@/ui/Button";

/**
 * The payment form inside the conversation's card. It is the payment provider's own hosted form: the card
 * number is typed in their frame, never in Jassim's page, and only their signed webhook activates anything.
 * Their script loads when the person asks to pay. Where it cannot, the provider's page stays one tap away.
 */
const SCRIPT = "https://cdn.whop.com/elements/amber/elements.js";
const READY_WITHIN_MS = 20_000;
type Element = { mount: (target: HTMLElement) => void; destroy: () => void };
type Elements = (options: object) => { checkout: { create: (options: object) => { create: (name: "checkout", options: object) => Element } } };
const provider = () => (window as { WhopElements?: Elements }).WhopElements;

/** The checkout and its environment, read from the page address the server returned; nothing else is trusted. */
export function embeddedCheckout(url: string): { id: string; environment: "sandbox" | "production" } | undefined {
  try {
    const { protocol, hostname, href } = new URL(url);
    if (protocol !== "https:" || !/^(?:[a-z0-9-]+\.)*whop\.com$/u.test(hostname)) return undefined;
    const id = href.match(/[/=#](ch_[A-Za-z0-9]+)/u)?.[1];
    return id ? { id, environment: /(?:^|\.)sandbox\.whop\.com$/u.test(hostname) ? "sandbox" : "production" } : undefined;
  } catch {
    return undefined;
  }
}

let loading: Promise<void> | undefined;
function loadProvider(): Promise<void> {
  if (provider()) return Promise.resolve();
  return (loading ??= new Promise<void>((resolve, reject) => {
    const script = Object.assign(document.createElement("script"), { src: SCRIPT, async: true });
    script.dataset.whopElements = "";
    script.onload = () => resolve();
    script.onerror = () => { loading = undefined; script.remove(); reject(new Error("payment form not loaded")); };
    document.head.append(script);
  }));
}

export function EmbeddedPayment({ url, start = false, testId }: { url: string; start?: boolean; testId?: string }) {
  const checkout = embeddedCheckout(url);
  const [state, setState] = useState<"IDLE" | "LOADING" | "READY" | "PAID" | "PAGE">(!checkout ? "PAGE" : start ? "LOADING" : "IDLE");
  const box = useRef<HTMLDivElement>(null);
  const open = state !== "IDLE" && state !== "PAGE";
  const id = checkout?.id;
  const environment = checkout?.environment;
  useEffect(() => {
    if (!open || !id) return;
    let element: Element | undefined;
    let gone = false;
    const fallBack = () => { if (!gone) setState((now) => (now === "LOADING" ? "PAGE" : now)); };
    const timer = window.setTimeout(fallBack, READY_WITHIN_MS);
    loadProvider().then(() => {
      if (gone || !box.current) return;
      const dark = document.documentElement.classList.contains("dark");
      const handle = provider()!({ environment, locale: "ar", appearance: { theme: { appearance: dark ? "dark" : "light" } } })
        .checkout.create({ checkoutConfiguration: id, onComplete: () => { if (!gone) setState("PAID"); } });
      element = handle.create("checkout", { onReady: () => { window.clearTimeout(timer); if (!gone) setState((now) => (now === "LOADING" ? "READY" : now)); }, onError: fallBack });
      element.mount(box.current);
    }).catch(fallBack);
    return () => { gone = true; window.clearTimeout(timer); element?.destroy(); };
  }, [open, id, environment]);

  if (state === "IDLE") return <Button size="sm" variant="gold" onClick={() => setState("LOADING")} data-testid={testId}>ادفع الآن</Button>;
  if (state === "PAGE")
    return <a className="inline-flex min-h-11 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground" href={url} target="_blank" rel="noopener noreferrer" data-testid={testId}>افتح صفحة الدفع الآمنة</a>;
  return (
    <div className="space-y-2" data-testid="embedded-payment">
      {state === "LOADING" && <p role="status" className="text-sm text-muted-foreground">جارٍ تجهيز نموذج الدفع الآمن…</p>}
      {state === "PAID" && <p role="status" className="font-medium text-success">تم الدفع. يتحدّث حسابك خلال لحظات؛ اكتب «استهلاكي» لترى الجديد.</p>}
      <div ref={box} className="min-w-0 overflow-hidden rounded-lg" />
      {state !== "PAID" && <a className="inline-flex min-h-11 items-center text-xs text-muted-foreground underline" href={url} target="_blank" rel="noopener noreferrer">لم يظهر النموذج؟ افتح صفحة الدفع</a>}
    </div>
  );
}
