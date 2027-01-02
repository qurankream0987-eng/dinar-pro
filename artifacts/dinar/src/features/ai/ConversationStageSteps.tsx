import React, { memo } from "react";
import { CheckCircle2, Globe, Loader2, Search, ShieldCheck, Upload, WifiOff } from "lucide-react";

export type ConversationLiveStage =
  | "uploading"
  | "understanding"
  | "searching"
  | "searchingWeb"
  | "verifying"
  | "offline";

export interface ConversationStageStepsProps {
  stage: ConversationLiveStage;
  dir?: "rtl" | "ltr";
  /** Optional custom server-provided status label (never internal reasoning). */
  customLabel?: string;
}

const STAGE_META: Record<
  ConversationLiveStage,
  { ar: string; en: string; stepIndex: number }
> = {
  uploading: { ar: "جاري رفع المرفقات بأمان…", en: "Uploading attachments safely…", stepIndex: 0 },
  understanding: { ar: "جاسم يفهم طلبك ويجهّز الرد…", en: "Jassim is understanding your request…", stepIndex: 1 },
  searching: { ar: "جاسم يبحث في المصادر الحقيقية داخل المنصة…", en: "Searching verified sources inside JassimAI…", stepIndex: 2 },
  searchingWeb: { ar: "جاسم يبحث في الخارج…", en: "Jassim is searching the web…", stepIndex: 2 },
  verifying: { ar: "جاري التحقق من حالة المحادثة دون تكرار العملية…", en: "Verifying conversation state without duplicating actions…", stepIndex: 2 },
  offline: { ar: "انقطع الاتصال — ستبقى رسالتك محفوظة حتى يعود الاتصال.", en: "Offline — your draft is preserved until connection returns.", stepIndex: -1 },
};

const STEP_LABELS_AR = ["استلام", "فهم", "بحث وتحقق"] as const;
const STEP_LABELS_EN = ["Receive", "Understand", "Search & Verify"] as const;

/**
 * G-UX-01 — Honest, Accessible Conversation Stage Indicator.
 *
 * Shows clear, user-friendly progress for real server-reported stages without
 * exposing internal chain-of-thought or fabricating completed operations.
 */
export const ConversationStageSteps = memo(function ConversationStageSteps({
  stage,
  dir = "rtl",
  customLabel,
}: ConversationStageStepsProps) {
  const isEn = dir === "ltr";
  const meta = STAGE_META[stage];
  const label = customLabel ?? (isEn ? meta.en : meta.ar);
  const steps = isEn ? STEP_LABELS_EN : STEP_LABELS_AR;

  const icon =
    stage === "offline" ? (
      <WifiOff size={15} aria-hidden="true" />
    ) : stage === "uploading" ? (
      <Upload size={15} aria-hidden="true" />
    ) : stage === "searchingWeb" ? (
      <Globe size={15} aria-hidden="true" />
    ) : stage === "searching" ? (
      <Search size={15} aria-hidden="true" />
    ) : stage === "verifying" ? (
      <ShieldCheck size={15} aria-hidden="true" />
    ) : (
      <Loader2 size={15} className="ds-stream-spinner" aria-hidden="true" />
    );

  return (
    <div
      dir={dir}
      role="status"
      aria-live="polite"
      data-testid="conversation-stage-steps"
      data-stage={stage}
      className="flex flex-col gap-2 rounded-2xl border border-border/70 bg-card/85 px-3.5 py-2.5 text-xs shadow-xs"
    >
      <div className="flex items-center gap-2 font-semibold text-foreground">
        <span className="inline-flex shrink-0 text-primary">{icon}</span>
        <span>{label}</span>
      </div>

      {meta.stepIndex >= 0 && (
        <ol className="flex flex-wrap items-center gap-2 text-[11px]" aria-label={isEn ? "Execution stages" : "مراحل التنفيذ"}>
          {steps.map((stepText, idx) => {
            const done = idx < meta.stepIndex;
            const current = idx === meta.stepIndex;
            return (
              <li
                key={stepText}
                aria-current={current ? "step" : undefined}
                className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 ${
                  current
                    ? "bg-primary/15 font-bold text-foreground"
                    : done
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-muted-foreground"
                }`}
              >
                {done && <CheckCircle2 size={11} aria-hidden="true" />}
                <span>{stepText}</span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
});
