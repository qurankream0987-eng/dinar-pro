import { useEffect, useRef, useState, type ReactNode } from "react";
import { CircleCheck } from "lucide-react";
import { api } from "@/account/Account";
import { Button } from "@/ui/Button";
import { ConfirmEmail } from "./ConfirmEmail";
import { type CardForm, CardFields } from "./CardFields";
import { paymentReturn, returnAddress } from "./pay-words";
import { PayWithSavedCard, type Price, SAVED_CARD_CHANGED, SaveCard } from "./SavedCard";

/**
 * The payment form inside the conversation's card. It is the payment provider's own hosted form: the card
 * number is typed in their frame, never in Jassim's page, and only their signed webhook activates anything.
 * Their script loads when the person asks to pay. Where it cannot, the provider's page stays one tap away.
 */
const SCRIPT = "https://cdn.whop.com/elements/amber/elements.js";
const READY_WITHIN_MS = 20_000;
type Element = { mount: (target: HTMLElement) => void; destroy: () => void };
type Payments = { create: (name: "payment" | "branding", options: object) => Element; createConfirmationToken: (input: object) => Promise<{ confirmationToken: string }>; destroy: () => void };
type Elements = (options: object) => { payments: { create: (options: object) => Payments; handleNextAction: (input: { clientSecret: string }) => Promise<{ status: string; redirected: boolean }> }; checkout: { create: (options: object) => { create: (name: "checkout", options: object) => Element } } };
export const provider = () => (window as { WhopElements?: Elements }).WhopElements;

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
export function loadProvider(): Promise<void> {
  if (provider()) return Promise.resolve();
  return (loading ??= new Promise<void>((resolve, reject) => {
    const script = Object.assign(document.createElement("script"), { src: SCRIPT, async: true });
    script.dataset.whopElements = "";
    script.onload = () => resolve();
    script.onerror = () => { loading = undefined; script.remove(); reject(new Error("payment form not loaded")); };
    document.head.append(script);
  }));
}

type Status = { state: "PENDING" | "PAID" | "FAILED" | "REFUNDED" | "ENDED"; title: string; until?: string; email?: string; price?: Price; savedCard?: { label?: string }; charge?: "SENT" | "DECLINED"; form?: CardForm; confirmEmail?: boolean };
const CHECK_EVERY_MS = 4_000;
/** Fired when any part of the app learns of a confirmed payment, so open cards ask the server again. */
export const PAYMENT_CONFIRMED = "jassim-payment-confirmed";
/** Fired when the account's email was confirmed in a card: every open card then asks again and shows its own form. */
const EMAIL_CONFIRMED = "jassim-email-confirmed";

/** A checkout opened from a card that is not stored with it; the card finds its payment again after a reload. */
const memory = (key: string) => `jassim-pay:${key}`;
export function rememberCheckout(key: string | undefined, url: string) {
  try { if (key) localStorage.setItem(memory(key), url); } catch { /* the card then forgets after a reload */ }
}
export function forgetCheckout(key: string) {
  try { localStorage.removeItem(memory(key)); } catch { /* nothing was kept */ }
}
export function rememberedCheckout(key: string | undefined): string | undefined {
  try { return (key && localStorage.getItem(memory(key))) || undefined; } catch { return undefined; }
}

/** The provider's own form for one checkout, mounted while it is shown. */
export function ProviderForm({ id, environment, email, onReady, onComplete, onFail }: { id: string; environment: "sandbox" | "production"; email?: string; onReady?: () => void; onComplete: () => void; onFail: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const calls = useRef({ onReady, onComplete, onFail });
  calls.current = { onReady, onComplete, onFail };
  useEffect(() => {
    let element: Element | undefined;
    let gone = false;
    let ready = false;
    const fallBack = () => { if (!gone && !ready) calls.current.onFail(); };
    const timer = window.setTimeout(fallBack, READY_WITHIN_MS);
    loadProvider().then(() => {
      if (gone || !box.current) return;
      const dark = document.documentElement.classList.contains("dark");
      const handle = provider()!({ environment, locale: "ar", appearance: { theme: { appearance: dark ? "dark" : "light" } } })
        .checkout.create({ checkoutConfiguration: id, returnUrl: returnAddress(id), onComplete: () => { if (!gone) calls.current.onComplete(); } });
      element = handle.create("checkout", { ...(email ? { buyerEmail: email, lockBuyerEmail: true } : {}), onReady: () => { window.clearTimeout(timer); ready = true; if (!gone) calls.current.onReady?.(); }, onError: fallBack });
      element.mount(box.current);
    }).catch(fallBack);
    return () => { gone = true; window.clearTimeout(timer); element?.destroy(); };
    // The email is read once, when the form opens: a later answer must not rebuild a form being filled.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, environment]);
  return <div ref={box} className="min-w-0 overflow-hidden rounded-lg" />;
}

/**
 * One payment, from its button to «تم الدفع». `children` is what the card says while it is unpaid. Once the
 * server has the provider's signed confirmation, the card shows what was paid for and no button to pay again.
 */
export function EmbeddedPayment({ url, start = false, active = true, words = true, testId, children, onPaid }: { url: string; start?: boolean; active?: boolean; words?: boolean; testId?: string; children?: ReactNode; onPaid?: () => void }) {
  const checkout = embeddedCheckout(url);
  const [state, setState] = useState<"IDLE" | "LOADING" | "READY" | "PAID" | "PAGE">(!checkout ? "PAGE" : start ? "LOADING" : "IDLE");
  const [status, setStatus] = useState<Status>();
  const [asked, setAsked] = useState(false);
  // Back from the provider's page: this payment is followed as closely as one made here, and for a minute no button offers to pay it again.
  const [back, setBack] = useState(Boolean(checkout && paymentReturn.payment && paymentReturn.checkout === checkout.id));
  const [left, setLeft] = useState(back);
  useEffect(() => {
    if (!back) return;
    const timer = window.setTimeout(() => setBack(false), 60_000);
    return () => window.clearTimeout(timer);
  }, [back]);
  const [otherWay, setOtherWay] = useState(false);
  const [readyForm, setReadyForm] = useState(false);
  const [sent, setSent] = useState(false);
  const [refused, setRefused] = useState(false);
  const paid = useRef(onPaid);
  paid.current = onPaid;
  const id = checkout?.id;
  const environment = checkout?.environment;
  const settled = Boolean(status && status.state !== "PENDING");
  const open = active && !settled && state !== "IDLE" && state !== "PAGE";
  const card = status?.savedCard?.label;
  const cardSent = !refused && (sent || status?.charge === "SENT");
  const cardAsks = active && !settled && !otherWay && !refused && !cardSent && status?.charge !== "DECLINED" && Boolean(card && status?.price) && state !== "PAID";
  const paying = open || left || cardSent;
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
        if (next.charge !== "SENT") setSent(false);
        if (next.state === "PAID") paid.current?.();
        if (next.state !== "PENDING") return;
      } catch { /* asked again below */ }
      finally { if (!gone) setAsked(true); }
      if (!gone && --checks > 0) timer = window.setTimeout(() => void check(), CHECK_EVERY_MS);
    };
    const again = () => { if (document.visibilityState === "visible") void check(); };
    void check();
    window.addEventListener(PAYMENT_CONFIRMED, again);
    window.addEventListener(EMAIL_CONFIRMED, again);
    window.addEventListener(SAVED_CARD_CHANGED, again);
    document.addEventListener("visibilitychange", again);
    return () => { gone = true; window.clearTimeout(timer); window.removeEventListener(PAYMENT_CONFIRMED, again); window.removeEventListener(EMAIL_CONFIRMED, again); window.removeEventListener(SAVED_CARD_CHANGED, again); document.removeEventListener("visibilitychange", again); };
  }, [id, settled, paying, active]);

  if (status?.state === "PAID")
    return (
      <div className="space-y-3">
      <div role="status" className="flex items-start gap-2 rounded-lg border border-success bg-success-soft p-3" data-testid="payment-paid">
        <CircleCheck size={20} className="mt-0.5 shrink-0 text-success" aria-hidden />
        <div><p className="font-semibold text-success">تم الدفع</p><p>{status.title}{status.until && <>، حتى <bdi>{new Date(status.until).toLocaleDateString("ar", { day: "numeric", month: "long", year: "numeric" })}</bdi></>}</p></div>
      </div>
      {active && status.savedCard && !status.savedCard.label && <SaveCard />}
      </div>
    );
  if (settled) return <p role="status" className="text-sm text-muted-foreground" data-testid="payment-ended">{status!.state === "REFUNDED" ? `استُرد مبلغ: ${status!.title}.` : status!.state === "FAILED" ? "لم يكتمل هذا الدفع. اطلبه من جديد في المحادثة." : "انتهت عملية الدفع هذه."}</p>;
  if (!active) return <>{children}</>;
  if (cardSent) return <>{children}<p role="status" className="text-sm text-muted-foreground" data-testid="saved-card-sent">أرسل جاسم الدفع من بطاقتك، وننتظر تأكيده…</p></>;
  if (back) return <>{children}<p role="status" className="text-sm text-muted-foreground" data-testid="payment-back">عدت من صفحة الدفع، وننتظر تأكيده…</p></>;
  if (cardAsks) return <>{children}<PayWithSavedCard words={words} checkoutId={id!} title={status!.title} price={status!.price!} card={card!} onSent={() => setSent(true)} onDeclined={() => setRefused(true)} onOther={() => { setOtherWay(true); setState((now) => (now === "IDLE" ? "LOADING" : now)); }} /></>;
  const declined = (refused || status?.charge === "DECLINED") && <p role="alert" className="text-sm text-destructive" data-testid="saved-card-declined">لم تُقبل بطاقتك المحفوظة، ولم يُخصم شيء. ادفع من النموذج.</p>;
  if (state === "IDLE") return <>{children}{declined}<Button size="sm" variant="gold" onClick={() => setState("LOADING")} data-testid={testId}>ادفع الآن</Button></>;
  if (state === "PAGE")
    return <>{children}{declined}<a onClick={() => setLeft(true)} className="inline-flex min-h-11 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground" href={url} target="_blank" rel="noopener noreferrer" data-testid={testId}>افتح صفحة الدفع الآمنة</a></>;
  const own = !readyForm && status?.price && status.email ? status.form : undefined;
  const askEmail = !own && !readyForm && Boolean(status?.confirmEmail);
  const useReadyForm = () => { setReadyForm(true); setState("LOADING"); };
  return (
    <div className="space-y-2" data-testid="embedded-payment">
      {children}
      {declined}
      {state === "LOADING" && !askEmail && <p role="status" className="text-sm text-muted-foreground">جارٍ تجهيز نموذج الدفع الآمن…</p>}
      {state === "PAID" && <p role="status" className="text-sm text-muted-foreground">أُرسل الدفع، وننتظر تأكيده…</p>}
      {/* The first answer brings the account's email; without an answer the form still opens, with an empty field. */}
      {asked && own && state !== "PAID" && <>
        <CardFields form={own} email={status!.email!} checkoutId={id!} label={`ادفع ${status!.price!.label}`} onReady={() => setState((now) => (now === "LOADING" ? "READY" : now))} onComplete={() => setState("PAID")} onFail={useReadyForm}
          send={(confirmationToken) => api(`/account/payments/${id}/confirm`, "POST", { confirmationToken, priceMinor: status!.price!.minor, currencyCode: status!.price!.currencyCode })} />
        {state === "READY" && <><p className="text-xs text-muted-foreground">قد تُضاف ضريبة بلدك إن وُجدت.</p><Button size="sm" variant="ghost" onClick={useReadyForm} data-testid="ready-form">طرق دفع أخرى</Button></>}
      </>}
      {askEmail && <ConfirmEmail onDone={() => { setState("LOADING"); window.dispatchEvent(new Event(EMAIL_CONFIRMED)); }} onOther={useReadyForm} />}
      {asked && !own && !askEmail && <ProviderForm id={id!} environment={environment!} email={status?.email} onReady={() => setState((now) => (now === "LOADING" ? "READY" : now))} onComplete={() => setState("PAID")} onFail={() => setState((now) => (now === "LOADING" ? "PAGE" : now))} />}
    </div>
  );
}
