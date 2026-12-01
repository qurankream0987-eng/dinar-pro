import { memo } from "react";
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw } from "lucide-react";
import type { StreamUxPhase } from "./stream-ux";

export interface StreamStatusBannerProps {
  phase: StreamUxPhase;
  dir?: "rtl" | "ltr" | "auto";
  message?: string;
  onRetry?: () => void;
  retryLabel?: string;
  testId?: string;
}

const LABELS: Record<Exclude<StreamUxPhase, "IDLE">, { ar: string; en: string; tone: "INFO" | "SUCCESS" | "WARNING" | "DANGER" }> = {
  INITIAL_LOADING: { ar: "جاسم يجهّز الرد…", en: "Jassim is preparing a response…", tone: "INFO" },
  ACTIVE_STREAMING: { ar: "جاسم يكتب الآن…", en: "Jassim is responding…", tone: "INFO" },
  WAITING_FOR_CARDS: { ar: "جاري جلب البيانات والبطاقات الموثوقة…", en: "Fetching verified data and cards…", tone: "INFO" },
  CARD_HYDRATING: { ar: "جاري مزامنة البطاقة مع أحدث حالة…", en: "Syncing card with latest state…", tone: "INFO" },
  COMPLETED: { ar: "اكتمل الرد.", en: "Response complete.", tone: "SUCCESS" },
  INTERRUPTED: {
    ar: "انقطع البث قبل اكتمال الرد؛ تم حفظ الجزء الذي وصل بأمان.",
    en: "Stream was interrupted before completion; received content has been preserved.",
    tone: "WARNING",
  },
  RECOVERABLE_ERROR: {
    ar: "تعذر الاتصال مؤقتاً؛ يتم التحقق من سجل المحادثة دون تكرار العملية.",
    en: "Connection interrupted; verifying conversation record without duplicating any operation.",
    tone: "WARNING",
  },
  NON_RECOVERABLE_ERROR: {
    ar: "تعذر إكمال هذا الرد حالياً.",
    en: "Unable to complete this response right now.",
    tone: "DANGER",
  },
};

/**
 * Unobtrusive, accessible status strip for all G3-05 streaming & reading-loop states.
 * Renders nothing in IDLE, never shows a permanent spinner after completion, and never
 * exposes internal reasoning.
 */
export const StreamStatusBanner = memo(function StreamStatusBanner({
  phase,
  dir = "rtl",
  message,
  onRetry,
  retryLabel,
  testId = "stream-status-banner",
}: StreamStatusBannerProps) {
  if (phase === "IDLE") return null;
  const isLtr = dir === "ltr";
  const cfg = LABELS[phase];
  const text = message ?? (isLtr ? cfg.en : cfg.ar);
  const isBusy =
    phase === "INITIAL_LOADING" ||
    phase === "ACTIVE_STREAMING" ||
    phase === "WAITING_FOR_CARDS" ||
    phase === "CARD_HYDRATING";

  return (
    <div
      dir={dir}
      role={cfg.tone === "DANGER" ? "alert" : "status"}
      aria-live={cfg.tone === "DANGER" ? "assertive" : "polite"}
      data-testid={testId}
      data-stream-phase={phase}
      data-tone={cfg.tone}
      className="ds-stream-banner"
    >
      <div className="ds-stream-banner-main">
        {isBusy ? (
          <Loader2 size={15} className="ds-stream-spinner" aria-hidden />
        ) : phase === "COMPLETED" ? (
          <CheckCircle2 size={15} aria-hidden />
        ) : (
          <AlertTriangle size={15} aria-hidden />
        )}
        <span>{text}</span>
      </div>
      {onRetry && (phase === "INTERRUPTED" || phase === "RECOVERABLE_ERROR" || phase === "NON_RECOVERABLE_ERROR") && (
        <button
          type="button"
          className="ds-card-continuity-btn"
          data-testid={`${testId}-retry`}
          onClick={onRetry}
        >
          <RefreshCw size={14} aria-hidden />
          <span>{retryLabel ?? (isLtr ? "Retry safely" : "إعادة المحاولة بأمان")}</span>
        </button>
      )}
    </div>
  );
});
