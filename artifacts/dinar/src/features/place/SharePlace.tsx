import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { MapPin } from "lucide-react";
import { useAccount } from "@/account/Account";
import { friendlyError } from "@/lib/errors";
import { Button } from "@/ui/Button";
import { Field, Select } from "@/ui/Field";
import { areasOf, holdPlace, PLACE_NOTICE, PLACE_REQUIRED_NOTE, readPoint, storePlace, type Place } from "./place";

/** The browser may leave its own question unanswered for ever: after this the list is offered too. */
const OFFER_LIST_AFTER_MS = 7_000;

type Props = {
  label?: string;
  onSaved?: (area: string) => void;
  /** At signup the place is required: the form asks for it, and the country names the list. */
  signup?: { country: string; onReady: (ready: boolean) => void; error?: string };
};

/**
 * A button, then Jassim's question, then the browser's own permission. When the device or the browser
 * gives no point, the user picks their area from a list instead, so nobody is locked out.
 */
export function SharePlace({ label = "شارك موقعي", onSaved, signup }: Props) {
  const account = useAccount();
  const country = signup?.country ?? account?.market?.id ?? "";
  const [step, setStep] = useState<"idle" | "ask" | "reading" | "done">("idle");
  const [area, setArea] = useState("");
  const [error, setError] = useState("");
  const [areas, setAreas] = useState<string[]>();
  const [without, setWithout] = useState(false);
  const attempt = useRef(0);
  const question = useRef<HTMLParagraphElement>(null);
  const ready = useRef(signup?.onReady);
  ready.current = signup?.onReady;
  useEffect(() => { if (step === "ask") question.current?.focus(); }, [step]);
  // A point held for a signup that was left is forgotten with the form (a created account has taken it already).
  const forSignup = Boolean(signup);
  useEffect(() => () => { attempt.current += 1; if (forSignup) { holdPlace(undefined); ready.current?.(false); } }, [forSignup]);

  const offerList = async () => {
    const mine = attempt.current;
    const offered = await areasOf(country).catch(() => undefined);
    if (mine !== attempt.current) return;
    setAreas(offered?.areas ?? []);
    // This country has no list of its own: a device that cannot answer must not lock the user out.
    if (forSignup && offered?.optional) { setWithout(true); ready.current?.(true); }
  };
  const keep = async (place: Place) => {
    if (forSignup) {
      holdPlace(place);
      ready.current?.(true);
      setArea("name" in place ? place.name : "");
    } else {
      const saved = (await storePlace(place)).place?.label ?? "";
      setArea(saved);
      onSaved?.(saved);
    }
    setStep("done");
  };
  const failed = (cause: unknown) => setError((cause as { status?: number }).status ? friendlyError(cause) : (cause as Error).message);
  const agree = async () => {
    const mine = ++attempt.current;
    setStep("reading");
    setError("");
    const slow = setTimeout(() => void offerList(), OFFER_LIST_AFTER_MS);
    try {
      const point = await readPoint();
      if (mine === attempt.current) await keep(point);
    } catch (cause) {
      if (mine !== attempt.current) return;
      failed(cause);
      setStep("ask");
      if (!(cause as { status?: number }).status) void offerList();
    } finally {
      clearTimeout(slow);
    }
  };
  const pick = (name: string) => {
    if (!name) return;
    attempt.current += 1;
    setError("");
    keep({ name }).catch((cause) => { failed(cause); setStep("ask"); });
  };

  if (step === "done")
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <p role="status" className="flex items-center gap-2" data-testid="place-done">
          <MapPin size={16} aria-hidden className="shrink-0 text-primary" />
          {signup ? (area ? `منطقتك: ${area}. سأحفظها مع حسابك.` : "تم تحديد موقعك. سأحفظ منطقتك مع حسابك.") : area ? `حفظت منطقتك: ${area}.` : "حفظت موقعك التقريبي، ولم أعرف اسم منطقته."}
        </p>
        {signup && <button type="button" className="font-medium text-primary underline-offset-4 hover:underline" onClick={() => { holdPlace(undefined); ready.current?.(false); setStep("ask"); }}>تغيير</button>}
      </div>
    );
  if (step === "idle")
    return (
      <div className="grid gap-1.5">
        <Button type="button" variant="secondary" onClick={() => setStep("ask")} aria-invalid={signup?.error ? true : undefined} data-testid="button-share-place"><MapPin size={16} aria-hidden />{label}</Button>
        {signup && (signup.error ? <p className="text-xs font-medium text-destructive">{signup.error}</p> : <p className="text-xs text-muted-foreground">{PLACE_REQUIRED_NOTE}</p>)}
      </div>
    );
  return (
    <section aria-label="الموافقة على حفظ الموقع" className="grid gap-2 rounded-2xl border border-border p-4" data-testid="place-consent">
      <p ref={question} tabIndex={-1} className="font-semibold outline-none">توافق أن يحفظ جاسم موقعك التقريبي؟</p>
      {PLACE_NOTICE.map((line) => <p key={line} className="text-sm leading-6 text-muted-foreground">{line}</p>)}
      <p className="text-sm"><Link href="/privacy" target="_blank" className="underline underline-offset-4">سياسة الخصوصية</Link></p>
      {error && <p role="alert" className="text-sm font-medium text-destructive" data-testid="place-error">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" loading={step === "reading"} onClick={() => void agree()} data-testid="button-place-agree">{error ? "حاول مرة أخرى" : "أوافق"}</Button>
        <Button type="button" variant="ghost" onClick={() => { attempt.current += 1; setError(""); setStep("idle"); }} data-testid="button-place-decline">{signup ? "لا أوافق" : "ليس الآن"}</Button>
      </div>
      {step === "reading" && <p role="status" className="text-sm text-muted-foreground">اختر «السماح» في نافذة المتصفح إن ظهرت.</p>}
      {areas && areas.length > 0 && (
        <Field label="أو وافق واختر أقرب منطقة إليك">
          <Select defaultValue="" onChange={(event) => pick(event.target.value)} data-testid="select-place-area">
            <option value="" disabled>اختر المنطقة</option>
            {areas.map((name) => <option key={name} value={name}>{name}</option>)}
          </Select>
        </Field>
      )}
      {without && <p role="status" className="text-sm text-muted-foreground">{areas?.length ? "إن لم تكن منطقتك في القائمة فأكمل التسجيل الآن، وشارك موقعك لاحقًا من حسابك." : "يمكنك إكمال التسجيل الآن، ومشاركة موقعك لاحقًا من حسابك."}</p>}
      {signup?.error && !error && !without && <p className="text-xs font-medium text-destructive">{signup.error}</p>}
    </section>
  );
}
