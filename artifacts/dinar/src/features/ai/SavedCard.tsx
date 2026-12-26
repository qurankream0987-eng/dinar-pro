import { useContext, useEffect, useRef, useState } from "react";
import { api } from "@/account/Account";
import { friendlyError } from "@/lib/errors";
import { Button } from "@/ui/Button";
import { ConfirmEmail } from "./ConfirmEmail";
import { type CardForm, CardFields } from "./CardFields";
import { embeddedCheckout, ProviderForm } from "./EmbeddedPayment";
import { askToPay, LastMessageContext, paymentReturn } from "./pay-words";

export type Price = { minor: number; currencyCode: string; label: string };
/** Fired when a card was saved or deleted, so open cards ask the server again. */
export const SAVED_CARD_CHANGED = "jassim-saved-card-changed";
const changed = () => window.dispatchEvent(new Event(SAVED_CARD_CHANGED));

/** The one question before a payment with the saved card: what, how much, from which card. Every payment needs its own yes; `words` lets a written «نعم» be it, only on the conversation's last card. */
export function PayWithSavedCard({ words: allowed, checkoutId, title, price, card, onSent, onDeclined, onOther }: { words: boolean; checkoutId: string; title: string; price: Price; card: string; onSent: () => void; onDeclined: () => void; onOther: () => void }) {
  const words = useContext(LastMessageContext) && allowed;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);
  const pay = async () => {
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const result = await api(`/account/payments/${checkoutId}/charge`, "POST", { priceMinor: price.minor, currencyCode: price.currencyCode });
      if (result.state === "DECLINED") onDeclined();
      else onSent();
    } catch (cause) {
      setError(friendlyError(cause, "لم نتأكد من نتيجة الدفع. انتظر قليلًا قبل أن تعيد المحاولة."));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };
  const latest = useRef(pay);
  latest.current = pay;
  useEffect(() => (words ? askToPay(() => void latest.current()) : undefined), [words]);
  return (
    <div className="space-y-2 rounded-lg border border-primary/40 p-3" data-testid="pay-with-saved-card">
      <p className="font-medium">موافق على دفع <bdi>{price.label}</bdi> مقابل {title}؟</p>
      <p className="text-sm text-muted-foreground">من بطاقتك المحفوظة: <bdi>{card}</bdi>. قد تُضاف ضريبة بلدك إن وُجدت.</p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" variant="gold" disabled={busy} onClick={() => void pay()} data-testid="saved-card-yes">{busy ? "جاسم يدفع…" : "نعم، ادفع"}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onOther} data-testid="saved-card-other">طريقة أخرى</Button>
      </div>
      {words && <p className="text-xs text-muted-foreground">أو اكتب «نعم» أو «جاسم ادفع».</p>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

/** Saving a card: an explicit yes, then the provider's own form. Nothing is charged. */
export function SaveCard() {
  const [form, setForm] = useState<{ url?: string; fields?: CardForm; email?: string }>();
  const [state, setState] = useState<"ASK" | "OPENING" | "EMAIL" | "FORM" | "CHECKING" | "SAVED">(paymentReturn.cardSaved ? "CHECKING" : "ASK");
  const [label, setLabel] = useState("");
  const [error, setError] = useState("");
  const gone = useRef(false);
  useEffect(() => { gone.current = false; return () => { gone.current = true; }; }, []);
  const open = async (hosted = false) => {
    setState("OPENING");
    setError("");
    try {
      const started = await api("/account/saved-card/setup", "POST", { consent: true, ...(hosted ? { hosted } : {}) });
      if (started.confirmEmail) return setState("EMAIL");
      if (!(started.form && started.email) && !embeddedCheckout(started.checkoutUrl ?? "")) throw new Error();
      setForm({ url: started.checkoutUrl, fields: started.form, email: started.email });
      setState("FORM");
    } catch (cause) {
      setError(friendlyError(cause, "تعذر فتح نموذج حفظ البطاقة الآن."));
      setState("ASK");
    }
  };
  const confirm = async () => {
    setState("CHECKING");
    for (let left = 8; left > 0 && !gone.current; left--) {
      try {
        const saved = await api("/account/saved-card/confirm", "POST", {});
        if (saved.label) { setLabel(saved.label); setState("SAVED"); changed(); return; }
      } catch (cause) {
        setError(friendlyError(cause, "تعذر حفظ البطاقة الآن."));
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 2_000));
    }
    setError((now) => now || "لم يصل تأكيد حفظ البطاقة. لم يُخصم شيء؛ جرّب مرة أخرى.");
    setForm(undefined);
    setState("ASK");
  };
  // The provider may bring the person back after saving: the card is then confirmed without another tap.
  useEffect(() => {
    if (paymentReturn.cardSaved) void confirm().finally(() => { paymentReturn.cardSaved = false; });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const checkout = form?.url ? embeddedCheckout(form.url) : undefined;
  if (state === "SAVED") return <p role="status" className="text-sm text-success" data-testid="card-saved">حُفظت بطاقتك: <bdi>{label}</bdi>. في الشراء القادم يكفي أن تقول «نعم» على السعر.</p>;
  return (
    <div className="space-y-2" data-testid="save-card">
      {(state === "ASK" || state === "OPENING") && <>
        <p className="text-sm text-muted-foreground">احفظ بطاقتك ليدفع جاسم عنك مشترياتك من جاسم. لا يُخصم شيء الآن ولا لاحقًا إلا بعد أن توافق على السعر في كل مرة. رقم البطاقة يُحفظ لدى مزوّد الدفع، لا عند جاسم، وتحذفها متى شئت.</p>
        <Button size="sm" variant="secondary" disabled={state === "OPENING"} onClick={() => void open()} data-testid="save-card-open">{state === "OPENING" ? "جارٍ الفتح…" : "أوافق، احفظ بطاقتي"}</Button>
      </>}
      {state === "CHECKING" && <p role="status" className="text-sm text-muted-foreground">نتأكد من حفظ البطاقة…</p>}
      {state === "EMAIL" && <ConfirmEmail onDone={() => void open()} onOther={() => void open(true)} />}
      {state === "FORM" && form?.fields && form.email && <CardFields form={form.fields} email={form.email} label="احفظ البطاقة" send={(confirmationToken) => api("/account/saved-card/confirm", "POST", { confirmationToken })} onComplete={() => void confirm()} onFail={() => void open(true)} />}
      {state === "FORM" && checkout && <ProviderForm id={checkout.id} environment={checkout.environment} email={form?.email} onComplete={() => void confirm()} onFail={() => { setError("تعذر إظهار نموذج حفظ البطاقة."); setState("ASK"); }} />}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

/** The saved card on the usage card, with its delete button. */
export function SavedCardRow({ label, active }: { label: string; active: boolean }) {
  const [state, setState] = useState<"SHOWN" | "ASK" | "BUSY" | "GONE">("SHOWN");
  const [note, setNote] = useState("");
  const forget = async () => {
    setState("BUSY");
    try {
      const { deletedAtProvider } = await api("/account/saved-card", "DELETE", {});
      setNote(deletedAtProvider ? "حُذفت بطاقتك." : "حذف جاسم بطاقتك ولن يستخدمها. قد يُبقيها مزوّد الدفع إن كان لك اشتراك يُجدَّد بها.");
      setState("GONE");
      changed();
    } catch (cause) {
      setNote(friendlyError(cause, "تعذر حذف البطاقة الآن."));
      setState("SHOWN");
    }
  };
  return (
    <div className="space-y-2 border-t border-border pt-3" data-testid="saved-card">
      {state !== "GONE" && <p>بطاقتك المحفوظة: <bdi className="font-semibold">{label}</bdi></p>}
      {active && state === "SHOWN" && <Button size="sm" variant="ghost" onClick={() => setState("ASK")} data-testid="saved-card-delete">احذف بطاقتي</Button>}
      {(state === "ASK" || state === "BUSY") && <div className="flex flex-wrap gap-2"><Button size="sm" variant="secondary" disabled={state === "BUSY"} onClick={() => void forget()} data-testid="saved-card-delete-yes">{state === "BUSY" ? "جارٍ الحذف…" : "نعم، احذفها"}</Button><Button size="sm" variant="ghost" disabled={state === "BUSY"} onClick={() => setState("SHOWN")}>إبقاء</Button></div>}
      {note && <p role="status" className="text-sm text-muted-foreground">{note}</p>}
    </div>
  );
}
