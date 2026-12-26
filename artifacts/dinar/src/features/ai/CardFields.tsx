import { useEffect, useRef, useState } from "react";
import { friendlyError } from "@/lib/errors";
import { Button } from "@/ui/Button";
import { loadProvider, provider } from "./EmbeddedPayment";
import { returnAddress } from "./pay-words";

export type CardForm = { accountId: string; environment: "sandbox" | "production"; currency: string; amountMinor?: number };
type Sent = { state?: string; clientSecret?: string };
const READY_WITHIN_MS = 20_000;

/**
 * The card typed in the payment provider's secure fields, in our own card with our own button. The number
 * stays in their frames; we receive a single-use token. The server adds the account's email, so nobody is
 * asked to sign in to the provider. Without an amount the card is saved and nothing is charged.
 */
export function CardFields({ form, email, checkoutId, label, send, onReady, onComplete, onFail }: { form: CardForm; email: string; checkoutId?: string; label: string; send: (token: string) => Promise<Sent>; onReady?: () => void; onComplete: () => void; onFail: () => void }) {
  const fields = useRef<HTMLDivElement>(null), notice = useRef<HTMLDivElement>(null);
  const calls = useRef({ onReady, onComplete, onFail });
  calls.current = { onReady, onComplete, onFail };
  const whop = useRef<ReturnType<NonNullable<ReturnType<typeof provider>>>>(undefined);
  const payments = useRef<ReturnType<NonNullable<typeof whop.current>["payments"]["create"]>>(undefined);
  const [complete, setComplete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false), gone = useRef(false);
  const { accountId, environment, currency, amountMinor } = form;
  useEffect(() => {
    gone.current = false;
    let ready = false;
    const fallBack = () => { if (!gone.current && !ready) calls.current.onFail(); };
    const timer = window.setTimeout(fallBack, READY_WITHIN_MS);
    loadProvider().then(() => {
      if (gone.current || !fields.current || !notice.current) return;
      const dark = document.documentElement.classList.contains("dark");
      whop.current = provider()!({ environment, locale: "ar", appearance: { theme: { appearance: dark ? "dark" : "light" } } });
      payments.current = whop.current.payments.create({
        accountId, currency, ...(amountMinor ? { amount: amountMinor } : { mode: "setup" }),
        paymentMethodConfiguration: { enabled: ["card"], disabled: [], include_platform_defaults: false },
        returnUrl: checkoutId ? returnAddress(checkoutId) : `${window.location.origin}${window.location.pathname}`,
      });
      payments.current.create("payment", { onChange: (event: { complete?: boolean }) => setComplete(Boolean(event.complete)), onReady: () => { window.clearTimeout(timer); ready = true; if (!gone.current) calls.current.onReady?.(); }, onError: fallBack }).mount(fields.current);
      payments.current.create("branding", {}).mount(notice.current);
    }).catch(fallBack);
    return () => { gone.current = true; window.clearTimeout(timer); payments.current?.destroy(); payments.current = undefined; };
  }, [accountId, environment, currency, amountMinor, checkoutId]);

  const pay = async () => {
    if (sending.current || !payments.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    let token: string;
    try {
      token = (await payments.current.createConfirmationToken({ billingDetails: { email } })).confirmationToken;
    } catch (cause) {
      sending.current = false;
      if (gone.current) return;
      setBusy(false);
      // The provider insists on its own sign-in: only its ready form can do that.
      if (/sign_in_required/iu.test(`${(cause as { code?: string })?.code} ${(cause as Error)?.message}`)) calls.current.onFail();
      else setError("راجع بيانات البطاقة ثم حاول مرة أخرى. لم يُخصم شيء.");
      return;
    }
    try {
      const sent = await send(token);
      let status = sent.state === "DECLINED" ? "failed" : "processing";
      if (sent.clientSecret) {
        const step = await whop.current!.payments.handleNextAction({ clientSecret: sent.clientSecret });
        if (step.redirected) return;
        status = step.status;
      }
      if (gone.current) return;
      if (status === "succeeded" || status === "processing" || status === "confirming") calls.current.onComplete();
      else setError(status === "requires_action" ? "لم يكتمل تأكيد البنك. اضغط مرة أخرى لإكماله." : "لم تُقبل البطاقة، ولم يُخصم شيء. جرّب بطاقة أخرى.");
    } catch (cause) {
      if (!gone.current) setError(friendlyError(cause, "لم نتأكد من النتيجة. انتظر قليلًا قبل أن تعيد المحاولة."));
    } finally {
      sending.current = false;
      if (!gone.current) setBusy(false);
    }
  };
  return (
    <div className="space-y-3" data-testid="card-fields">
      <div ref={fields} className="min-w-0" />
      <div ref={notice} className="min-w-0" />
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button size="sm" variant="gold" disabled={!complete || busy} onClick={() => void pay()} data-testid="card-fields-pay">{busy ? "لحظة…" : label}</Button>
    </div>
  );
}
