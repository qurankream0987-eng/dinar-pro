import { useState, type FormEvent } from "react";
import { api } from "@/account/Account";
import { friendlyError } from "@/lib/errors";
import { Button } from "@/ui/Button";
import { Field, Input } from "@/ui/Field";

/** The account's email, confirmed once inside the payment card: the provider gets it from our server, so paying needs no sign-in elsewhere. */
export function ConfirmEmail({ onDone, onOther }: { onDone: () => void; onOther: () => void }) {
  const [email, setEmail] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const run = (work: () => Promise<void>) => async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try { await work(); } catch (cause) { setError(friendlyError(cause, "تعذر تأكيد البريد الآن.")); } finally { setBusy(false); }
  };
  const send = run(async () => { setChallengeId((await api("/account/email/verification", "POST", { email: email.trim() })).challengeId); setCode(""); });
  const confirm = run(async () => { await api("/account/email/verification/confirm", "POST", { challengeId, code }); onDone(); });
  return (
    <div className="space-y-3" data-testid="confirm-email">
      {!challengeId
        ? <form onSubmit={(event) => void send(event)} className="space-y-3">
            <p className="text-sm text-muted-foreground">أكّد بريدك مرة واحدة، ثم اكتب بطاقتك هنا. نرسله إلى مزوّد الدفع مع عمليتك.</p>
            <Field label="البريد الإلكتروني"><Input type="email" dir="ltr" autoComplete="email" maxLength={320} required value={email} onChange={(event) => setEmail(event.target.value)} data-testid="confirm-email-address" /></Field>
            <Button type="submit" size="sm" variant="gold" disabled={busy || !email.trim()} data-testid="confirm-email-send">{busy ? "جارٍ الإرسال…" : "أرسل الرمز"}</Button>
          </form>
        : <form onSubmit={(event) => void confirm(event)} className="space-y-3">
            <p className="text-sm text-muted-foreground">أرسلنا رمزًا من ستة أرقام إلى <bdi dir="ltr">{email.trim()}</bdi>. صالح لعشر دقائق.</p>
            <Field label="رمز التأكيد"><Input inputMode="numeric" dir="ltr" autoComplete="one-time-code" required value={code} onChange={(event) => setCode(event.target.value.replace(/\D/gu, "").slice(0, 6))} data-testid="confirm-email-code" /></Field>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" size="sm" variant="gold" disabled={busy || code.length !== 6} data-testid="confirm-email-done">{busy ? "لحظة…" : "أكّد وأكمل"}</Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { setChallengeId(""); setError(""); }}>تغيير البريد</Button>
            </div>
          </form>}
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button size="sm" variant="ghost" onClick={onOther} data-testid="confirm-email-other">طرق دفع أخرى</Button>
    </div>
  );
}
