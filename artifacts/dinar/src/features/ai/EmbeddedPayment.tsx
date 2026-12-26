import { useEffect, useRef, useState, type ReactNode } from "react";
import { CircleCheck } from "lucide-react";
import { api } from "@/account/Account";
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

type Status = { state: "PENDING" | "PAID" | "FAILED" | "REFUNDED" | "ENDED"; title: string; until?: string; email?: string };
const CHECK_EVERY_MS = 4_000;
/** Fired when any part of the app learns of a confirmed payment, so open cards ask the server again. */
export const PAYMENT_CONFIRMED = "jassim-payment-confirmed";

/** A checkout opened from a card that is not stored with it; the card finds its payment again after a reload. */
const memory = (key: string) => `jassim-pay:${key}`;
export function rememberCheckout(key: string | undefined, url: string) {
  try { if (key) localStorage.setItem(memory(key), url); } catch { /* the card then forgets after a reload */ }
}
export function rememberedCheckout(key: string | undefined): string | undefined {
  try { return (key && localStorage.getItem(memory(key))) || undefined; } catch { return undefined; }
}

/**
 * One payment, from its button to «تم الدفع». `children` is what the card says while it is unpaid. Once the
 * server has the provider's signed confirmation, the card shows what was paid for and no button to pay again.
 */
export function EmbeddedPayment({ url, start = false, active = true, testId, children, onPaid }: { url: string; start?: boolean; active?: boolean; testId?: string; children?: ReactNode; onPaid?: () => void }) {
  const checkout = embeddedCheckout(url);
  const [state, setState] = useState<"IDLE" | "LOADING" | "READY" | "PAID" | "PAGE">(!checkout ? "PAGE" : start ? "LOADING" : "IDLE");
  const [status, setStatus] = useState<Status>();
  const [asked, setAsked] = useState(false);
  const [left, setLeft] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const paid = useRef(onPaid);
  paid.current = onPaid;
  const id = checkout?.id;
  const environment = checkout?.environment;
  const settled = Boolean(status && status.state !== "PENDING");
  const open = active && !settled && state !== "IDLE" && state !== "PAGE";
  const paying = open || left;
  useEffect(() => {
    if (!id || settled) return;
    let gone = false;
    let timer = 0;
    // Someone paying is followed for ten minutes; a card only shown asks briefly, an old one once.
    let checks = paying ? 150 : active ? 5 : 1;
    const check = async () => {
      window.clearTimeout(timer);
      try {
        const next = (await api(`/account/payments/${id}`)) as Status;
        if (gone) return;
        setStatus(next);
        if (next.state === "PAID") paid.current?.();
        if (next.state !== "PENDING") return;
      } catch { /* asked again below */ }
      finally { if (!gone) setAsked(true); }
      if (!gone && --checks > 0) timer = window.setTimeout(() => void check(), CHECK_EVERY_MS);
    };
    const again = () => { if (document.visibilityState === "visible") void check(); };
    void check();
    window.addEventListener(PAYMENT_CONFIRMED, again);
    document.addEventListener("visibilitychange", again);
    return () => { gone = true; window.clearTimeout(timer); window.removeEventListener(PAYMENT_CONFIRMED, again); document.removeEventListener("visibilitychange", again); };
  }, [id, settled, paying, active]);
  const email = status?.email;
  useEffect(() => {
    // The first answer brings the account's email; without an answer the form still opens, with an empty field.
    if (!open || !id || !asked) return;
    let element: Element | undefined;
    let gone = false;
    const fallBack = () => { if (!gone) setState((now) => (now === "LOADING" ? "PAGE" : now)); };
    const timer = window.setTimeout(fallBack, READY_WITHIN_MS);
    loadProvider().then(() => {
      if (gone || !box.current) return;
      const dark = document.documentElement.classList.contains("dark");
      const handle = provider()!({ environment, locale: "ar", appearance: { theme: { appearance: dark ? "dark" : "light" } } })
        .checkout.create({ checkoutConfiguration: id, onComplete: () => { if (!gone) setState("PAID"); } });
      element = handle.create("checkout", { ...(email ? { buyerEmail: email, lockBuyerEmail: true } : {}), onReady: () => { window.clearTimeout(timer); if (!gone) setState((now) => (now === "LOADING" ? "READY" : now)); }, onError: fallBack });
      element.mount(box.current);
    }).catch(fallBack);
    return () => { gone = true; window.clearTimeout(timer); element?.destroy(); };
    // The email is read once, when the form opens: a later answer must not rebuild a form being filled.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, id, environment, asked]);

  if (status?.state === "PAID")
    return (
      <div role="status" className="flex items-start gap-2 rounded-lg border border-success bg-success-soft p-3" data-testid="payment-paid">
        <CircleCheck size={20} className="mt-0.5 shrink-0 text-success" aria-hidden />
        <div><p className="font-semibold text-success">تم الدفع</p><p>{status.title}{status.until && <>، حتى <bdi>{new Date(status.until).toLocaleDateString("ar", { day: "numeric", month: "long", year: "numeric" })}</bdi></>}</p></div>
      </div>
    );
  if (settled) return <p role="status" className="text-sm text-muted-foreground" data-testid="payment-ended">{status!.state === "REFUNDED" ? `استُرد مبلغ: ${status!.title}.` : status!.state === "FAILED" ? "لم يكتمل هذا الدفع. اطلبه من جديد في المحادثة." : "انتهت عملية الدفع هذه."}</p>;
  if (!active) return <>{children}</>;
  if (state === "IDLE") return <>{children}<Button size="sm" variant="gold" onClick={() => setState("LOADING")} data-testid={testId}>ادفع الآن</Button></>;
  if (state === "PAGE")
    return <>{children}<a onClick={() => setLeft(true)} className="inline-flex min-h-11 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground" href={url} target="_blank" rel="noopener noreferrer" data-testid={testId}>افتح صفحة الدفع الآمنة</a></>;
  return (
    <div className="space-y-2" data-testid="embedded-payment">
      {children}
      {state === "LOADING" && <p role="status" className="text-sm text-muted-foreground">جارٍ تجهيز نموذج الدفع الآمن…</p>}
      {state === "PAID" && <p role="status" className="text-sm text-muted-foreground">وصل الدفع، وننتظر تأكيده…</p>}
      <div ref={box} className="min-w-0 overflow-hidden rounded-lg" />
      {state !== "PAID" && <a className="inline-flex min-h-11 items-center text-xs text-muted-foreground underline" href={url} target="_blank" rel="noopener noreferrer">لم يظهر النموذج؟ افتح صفحة الدفع</a>}
    </div>
  );
}
