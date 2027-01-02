/**
 * G-10: email signup without a prior session, and password reset by an emailed code. Shown only when
 * /auth/me reports them on (DINAR_EMAIL_SIGNUP). The code goes to the inbox only; this page never asks
 * for an SMS code, a bank detail or any password other than the account's own new one.
 */
import { useState, type FormEvent } from "react";
import { Button } from "@/ui/Button";
import { Checkbox, Field, Input } from "@/ui/Field";
import { InlineAlert } from "@/ui/Feedback";
import { PhoneInput } from "@/ui/PhoneInput";
import { CountrySelector } from "@/ui/CountrySelector";
import { TermsAcknowledgementText } from "@/features/legal/TermsAcknowledgement";
import { useAccount } from "@/account/Account";
import { SharePlace } from "@/features/place/SharePlace";
import { saveHeldPlace } from "@/features/place/place";
import { detectCountry } from "@/lib/detect-country";

async function post(path: string, body: unknown): Promise<{ ok: boolean; status: number; data: any }> {
  const response = await fetch(`/api${path}`, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  let data: any = null;
  try { data = await response.json(); } catch { data = null; }
  return { ok: response.ok, status: response.status, data };
}
const problem = (r: { status: number; data: any }, fallback: string) => (r.status === 429 ? "محاولات كثيرة. حاول بعد قليل." : typeof r.data?.error === "string" ? r.data.error : fallback);
const codeInput = (value: string, set: (v: string) => void, testId: string) => (
  <Input type="text" inputMode="numeric" autoComplete="one-time-code" dir="ltr" maxLength={6} value={value} onChange={(e) => set(e.target.value.replace(/\D/g, "").slice(0, 6))} data-testid={testId} />
);

export function EmailSignupPanel({ onSignedIn }: { onSignedIn: () => void }) {
  const { placeSharing } = useAccount();
  const [detected] = useState(() => detectCountry());
  const [step, setStep] = useState<"email" | "code" | "details">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [token, setToken] = useState("");
  const [country, setCountry] = useState(detected.countryCode);
  const [dialCode, setDialCode] = useState(detected.callingCode!);
  const [phoneCountry, setPhoneCountry] = useState(detected.countryCode);
  const [phone, setPhone] = useState("");
  const [phoneAgain, setPhoneAgain] = useState("");
  const [error, setError] = useState("");
  const [hasPlace, setHasPlace] = useState(false);
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => { setBusy(true); setError(""); try { await work(); } finally { setBusy(false); } };

  const sendCode = (event?: FormEvent) => { event?.preventDefault(); return run(async () => {
    const r = await post("/auth/email/challenge", { email: email.trim() });
    if (!r.ok) return setError(problem(r, "تحقق من البريد الإلكتروني."));
    setStep("code");
  }); };
  const verify = (event: FormEvent) => { event.preventDefault(); return run(async () => {
    const r = await post("/auth/email/verify", { email: email.trim(), code });
    if (!r.ok) return setError(problem(r, "الرمز غير صحيح أو انتهت صلاحيته."));
    setToken(r.data.emailVerificationToken);
    setStep("details");
  }); };
  const create = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); const form = new FormData(event.currentTarget); return run(async () => {
    if (phone.trim() !== phoneAgain.trim()) return setError("اكتب رقم الهاتف مرتين بالشكل نفسه.");
    if (placeSharing && !hasPlace) return setError("شارك موقعك أو اختر منطقتك لإنشاء الحساب.");
    const r = await post("/auth/register", {
      displayName: String(form.get("displayName") ?? "").trim(), accountCountry: country, phoneCountryCode: dialCode, phoneNumber: phone.trim(), phoneNumberConfirm: phoneAgain.trim(),
      password: String(form.get("password") ?? ""), confirmPassword: String(form.get("confirmPassword") ?? ""), acceptTerms: form.get("acceptTerms") === "on", emailVerificationToken: token,
    });
    if (!r.ok) return setError(problem(r, "تعذر إنشاء الحساب. راجع البيانات."));
    await saveHeldPlace();
    onSignedIn();
  }); };

  return (
    <div className="grid gap-3" data-testid="email-signup-panel">
      {error && step !== "details" && <InlineAlert tone="danger" title="تعذر الإكمال">{error}</InlineAlert>}
      {step === "email" && (
        <form noValidate onSubmit={sendCode} className="grid gap-3">
          <Field label="البريد الإلكتروني" hint="نرسل إليه رمزًا من 6 أرقام لتأكيد أنه بريدك.">
            <Input type="email" autoComplete="email" dir="ltr" maxLength={320} value={email} onChange={(e) => setEmail(e.target.value)} data-testid="input-signup-email" />
          </Field>
          <Button type="submit" size="lg" block loading={busy} data-testid="button-signup-email-code">أرسل رمز التحقق</Button>
        </form>
      )}
      {step === "code" && (
        <form noValidate onSubmit={verify} className="grid gap-3">
          <p className="text-sm text-muted-foreground" data-testid="status-email-code-sent">إذا كان البريد صالحًا فسيصلك رمز خلال دقائق. افتح بريدك واكتب الرمز هنا.</p>
          <Field label="رمز التحقق">{codeInput(code, setCode, "input-signup-email-code")}</Field>
          <Button type="submit" size="lg" block loading={busy} disabled={code.length !== 6} data-testid="button-signup-email-verify">تأكيد البريد</Button>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void sendCode()}>إرسال رمز جديد</Button>
        </form>
      )}
      {step === "details" && (
        <form noValidate onSubmit={create} className="grid gap-3">
          <InlineAlert tone="info" title="تم تأكيد البريد">أكمل بياناتك. رقم الهاتف لا يُتحقق منه برسالة حاليًا، فاكتبه مرتين بعناية.</InlineAlert>
          <Field label="الاسم"><Input name="displayName" autoComplete="name" maxLength={80} /></Field>
          <Field label="دولة الحساب"><CountrySelector value={country} onChange={(c) => { setCountry(c.countryCode); if (c.callingCode) { setDialCode(c.callingCode); setPhoneCountry(c.countryCode); } }} /></Field>
          <Field label="رقم الهاتف">
            <PhoneInput name="phoneNumber" dialCode={dialCode} onDialCodeChange={setDialCode} countryCode={phoneCountry} onCountryChange={setPhoneCountry} value={phone} onChange={(e) => setPhone(e.target.value)} />
          </Field>
          <Field label="أعد كتابة رقم الهاتف">
            <PhoneInput name="phoneNumberConfirm" dialCode={dialCode} onDialCodeChange={setDialCode} countryCode={phoneCountry} onCountryChange={setPhoneCountry} value={phoneAgain} onChange={(e) => setPhoneAgain(e.target.value)} />
          </Field>
          <Field label="كلمة المرور" hint="12 حرفًا على الأقل."><Input name="password" type="password" autoComplete="new-password" maxLength={128} /></Field>
          <Field label="تأكيد كلمة المرور"><Input name="confirmPassword" type="password" autoComplete="new-password" maxLength={128} /></Field>
          {placeSharing && <SharePlace key={country} signup={{ country, onReady: setHasPlace }} />}
          <Checkbox name="acceptTerms"><TermsAcknowledgementText /></Checkbox>
          {error && <InlineAlert tone="danger">{error}</InlineAlert>}
          <Button type="submit" size="lg" block loading={busy} data-testid="button-email-signup-create">إنشاء الحساب</Button>
        </form>
      )}
    </div>
  );
}

export function PasswordResetPanel({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [step, setStep] = useState<"email" | "reset">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const run = async (work: () => Promise<void>) => { setBusy(true); setError(""); try { await work(); } finally { setBusy(false); } };
  const request = (event?: FormEvent) => { event?.preventDefault(); return run(async () => {
    const r = await post("/auth/password/reset-request", { email: email.trim() });
    if (!r.ok) return setError(problem(r, "تحقق من البريد الإلكتروني."));
    setStep("reset");
  }); };
  const reset = (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); const form = new FormData(event.currentTarget); return run(async () => {
    const r = await post("/auth/password/reset", { email: email.trim(), code, password: String(form.get("password") ?? ""), confirmPassword: String(form.get("confirmPassword") ?? "") });
    if (!r.ok) return setError(problem(r, "الرمز غير صحيح أو انتهت صلاحيته."));
    onDone();
  }); };
  return (
    <div className="grid gap-3" data-testid="password-reset-panel">
      <h2 className="text-base font-semibold">استعادة كلمة المرور</h2>
      {error && <InlineAlert tone="danger" title="تعذر الإكمال">{error}</InlineAlert>}
      {step === "email" ? (
        <form noValidate onSubmit={request} className="grid gap-3">
          <Field label="البريد الإلكتروني الموثّق في حسابك">
            <Input type="email" autoComplete="email" dir="ltr" maxLength={320} value={email} onChange={(e) => setEmail(e.target.value)} data-testid="input-reset-email" />
          </Field>
          <Button type="submit" size="lg" block loading={busy} data-testid="button-reset-request">أرسل رمز الاستعادة</Button>
        </form>
      ) : (
        <form noValidate onSubmit={reset} className="grid gap-3">
          <p className="text-sm text-muted-foreground">إذا كان البريد مرتبطًا بحساب فسيصلك رمز خلال دقائق. عند تغيير كلمة المرور تُغلق كل جلساتك المفتوحة.</p>
          <Field label="رمز الاستعادة">{codeInput(code, setCode, "input-reset-code")}</Field>
          <Field label="كلمة المرور الجديدة" hint="12 حرفًا على الأقل."><Input name="password" type="password" autoComplete="new-password" maxLength={128} /></Field>
          <Field label="تأكيد كلمة المرور الجديدة"><Input name="confirmPassword" type="password" autoComplete="new-password" maxLength={128} /></Field>
          <Button type="submit" size="lg" block loading={busy} disabled={code.length !== 6} data-testid="button-reset-submit">تغيير كلمة المرور</Button>
          <Button type="button" variant="secondary" disabled={busy} onClick={() => void request()}>إرسال رمز جديد</Button>
        </form>
      )}
      <Button type="button" variant="ghost" onClick={onCancel}>رجوع لتسجيل الدخول</Button>
    </div>
  );
}
