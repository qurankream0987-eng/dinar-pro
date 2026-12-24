import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { MapPin } from "lucide-react";
import { friendlyError } from "@/lib/errors";
import { Button } from "@/ui/Button";
import { holdPlace, PLACE_NOTICE, readPoint, storePlace } from "./place";

/** A button, then Jassim's question, then the browser's own permission. Refusing leaves everything as it was. */
export function SharePlace({ signup = false, label = "شارك موقعي", onSaved }: { signup?: boolean; label?: string; onSaved?: (area: string) => void }) {
  const [step, setStep] = useState<"idle" | "ask" | "reading" | "done">("idle");
  const [area, setArea] = useState("");
  const [error, setError] = useState("");
  const question = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (step === "ask") question.current?.focus(); }, [step]);
  // A point held for a signup that was left is forgotten with the form (a created account has taken it already).
  useEffect(() => () => { if (signup) holdPlace(undefined); }, [signup]);
  const agree = async () => {
    setStep("reading");
    setError("");
    try {
      const point = await readPoint();
      if (signup) holdPlace(point);
      else {
        const saved = (await storePlace(point)).place?.label ?? "";
        setArea(saved);
        onSaved?.(saved);
      }
      setStep("done");
    } catch (cause) {
      setError((cause as { status?: number }).status ? friendlyError(cause) : (cause as Error).message);
      setStep("idle");
    }
  };
  if (step === "done")
    return (
      <p role="status" className="flex items-center gap-2 text-sm" data-testid="place-done">
        <MapPin size={16} aria-hidden className="shrink-0 text-primary" />
        {signup ? "تمام، سأحفظ منطقتك مع حسابك الجديد." : area ? `حفظت منطقتك: ${area}.` : "حفظت موقعك التقريبي، ولم أعرف اسم منطقته."}
      </p>
    );
  if (step === "idle")
    return (
      <div className="grid gap-2">
        <Button type="button" variant="secondary" onClick={() => setStep("ask")} data-testid="button-share-place"><MapPin size={16} aria-hidden />{label}{signup ? " (اختياري)" : ""}</Button>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      </div>
    );
  return (
    <section aria-label="الموافقة على حفظ الموقع" className="grid gap-2 rounded-2xl border border-border p-4" data-testid="place-consent">
      <p ref={question} tabIndex={-1} className="font-semibold outline-none">توافق أن يحفظ جاسم موقعك التقريبي؟</p>
      {PLACE_NOTICE.map((line) => <p key={line} className="text-sm leading-6 text-muted-foreground">{line}</p>)}
      <p className="text-sm"><Link href="/privacy" target="_blank" className="underline underline-offset-4">سياسة الخصوصية</Link></p>
      <div className="flex flex-wrap gap-2">
        <Button type="button" loading={step === "reading"} onClick={() => void agree()} data-testid="button-place-agree">أوافق</Button>
        <Button type="button" variant="ghost" disabled={step === "reading"} onClick={() => setStep("idle")} data-testid="button-place-decline">ليس الآن</Button>
      </div>
    </section>
  );
}
