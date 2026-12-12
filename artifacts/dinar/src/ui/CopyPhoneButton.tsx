import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { buttonClass, type ButtonVariant } from "@/ui/Button";

/**
 * «نسخ الرقم» beside a tap-to-call link. It copies only a number the server already returned to
 * this signed-in viewer (a consented, published number); it never fetches or reveals anything
 * new. The E.164 form is copied so it dials from any phone or messaging app.
 */
export function CopyPhoneButton({
  phone,
  display,
  testId,
  variant = "secondary",
}: {
  phone: string;
  display: string;
  testId?: string;
  variant?: ButtonVariant;
}) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const copy = async () => {
    clearTimeout(timer.current);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
      await navigator.clipboard.writeText(phone);
      setState("copied");
    } catch {
      setState("failed");
    }
    timer.current = setTimeout(() => setState("idle"), 2500);
  };

  const label = state === "copied" ? "تم النسخ" : state === "failed" ? "تعذّر النسخ" : "نسخ الرقم";
  return (
    <button
      type="button"
      onClick={() => void copy()}
      className={buttonClass(variant, "sm")}
      aria-label={`نسخ الرقم ${display}`}
      data-testid={testId}
      data-state={state}
    >
      {state === "copied" ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}
      <span aria-live="polite">{label}</span>
    </button>
  );
}
