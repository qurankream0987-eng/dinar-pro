import { memo } from "react";
import { ArrowUpRight, Crown, Sparkles, Zap } from "lucide-react";
import { GlassCard3D } from "./GlassCard3D";

export interface UsageResourceView {
  resource: string;
  label: string;
  used: number;
  limit: number;
  remaining: number;
  included: boolean;
}

export interface UpgradeOverviewData {
  currentPlanLabel: string;
  renewsAtLabel: string;
  resources: UsageResourceView[];
  tokens: { used: number; limit: number; remaining: number };
  premiumTrial?: {
    eligible: boolean;
    enabled: boolean;
    status: "AVAILABLE" | "DISABLED" | "EXHAUSTED";
    used: number;
    limit: number;
    remaining: number;
    inProgress?: number;
  };
  billingNote?: string;
}

/**
 * Matches artifacts/dinar/src/features/ai/UsageSidebarCard.tsx props,
 * plus optional `overview` so Preview.tsx and storybook can render without live API hooks.
 */
export interface UpgradeCardProps {
  disabled?: boolean;
  onOpenInChat?: () => void;
  premiumTrialSelected?: boolean;
  onUsePremiumTrial?: () => void;
  /** Optional static data override for standalone rendering. */
  overview?: UpgradeOverviewData;
  /** Optional CTA to view/upgrade plans. */
  onUpgrade?: () => void;
  upgradeLabel?: string;
}

function MeterBar({ label, used, limit, testId }: { label: string; used: number; limit: number; testId: string }) {
  const safeLimit = Math.max(1, limit);
  const pct = Math.min(100, Math.round((used / safeLimit) * 100));
  const warning = pct >= 85;
  return (
    <div className="space-y-1.5" data-testid={testId}>
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-semibold" style={{ color: "var(--v2-text-primary)" }}>{label}</span>
        <span className="tabular-nums font-bold" style={{ color: warning ? "var(--v2-tone-warning-fg)" : "var(--v2-text-secondary)" }} dir="ltr">
          {used.toLocaleString("en-US")} / {limit.toLocaleString("en-US")}
        </span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-500/15" role="progressbar" aria-valuenow={used} aria-valuemin={0} aria-valuemax={limit} aria-label={label}>
        <div
          className="h-full rounded-full transition-all duration-300"
          style={{
            width: `${pct}%`,
            background: warning
              ? "linear-gradient(90deg, #f59e0b, #ef4444)"
              : "linear-gradient(90deg, #0a2347, #f59e0b)",
          }}
        />
      </div>
    </div>
  );
}

export const UpgradeCard = memo(function UpgradeCard({
  disabled = false,
  onOpenInChat,
  premiumTrialSelected = false,
  onUsePremiumTrial,
  overview,
  onUpgrade,
  upgradeLabel = "عرض الباقات والترقية",
}: UpgradeCardProps) {
  if (!overview) {
    return (
      <GlassCard3D dir="rtl" tone="NEUTRAL" ariaLabel="باقتك واستخدامك" testId="sidebar-account-usage" className="w-full max-w-[360px]">
        <div className="p-4 text-xs leading-relaxed" style={{ color: "var(--v2-text-muted)" }}>
          سجّل الدخول لعرض باقتك واستخدامك، أو مرّر بيانات <code>overview</code> للمعاينة.
        </div>
      </GlassCard3D>
    );
  }

  const resources = overview.resources.filter((r) => r.included);
  const trial = overview.premiumTrial;

  return (
    <GlassCard3D dir="rtl" tone="GOLD" ariaLabel="ترقية الباقة والاستخدام" testId="sidebar-account-usage" className="w-full max-w-[380px]">
      <div className="space-y-3.5 p-4">
        {/* Header */}
        <header className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className="grid size-10 shrink-0 place-items-center rounded-2xl border"
              style={{
                borderColor: "var(--v2-accent-gold-border)",
                background: "var(--v2-accent-gold-bg)",
                color: "var(--v2-accent-gold)",
              }}
              aria-hidden="true"
            >
              <Crown size={18} />
            </span>
            <div className="min-w-0">
              <h3 className="truncate text-[15px] font-bold" style={{ color: "var(--v2-text-primary)" }}>
                {overview.currentPlanLabel}
              </h3>
              <p className="text-[11px]" style={{ color: "var(--v2-text-muted)" }}>
                تتجدد الحصة: {overview.renewsAtLabel}
              </p>
            </div>
          </div>
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold"
            style={{
              borderColor: "var(--v2-accent-gold-border)",
              background: "var(--v2-accent-gold-bg)",
              color: "var(--v2-accent-gold)",
            }}
          >
            <Zap size={11} aria-hidden="true" /> استخدامك
          </span>
        </header>

        {/* Usage meters */}
        <div className="v2-glass-inset space-y-3 p-3">
          {resources.map((item) => (
            <div key={item.resource} className="space-y-1">
              <MeterBar
                label={item.label}
                used={item.used}
                limit={item.limit}
                testId={`sidebar-usage-${item.resource.toLowerCase()}`}
              />
              <p className="text-[11px]" style={{ color: "var(--v2-text-muted)" }}>
                المتبقي: {item.remaining.toLocaleString("en-US")} من {item.limit.toLocaleString("en-US")}
              </p>
            </div>
          ))}

          <div className="space-y-1">
            <MeterBar
              label="معالجة الذكاء (الرموز)"
              used={overview.tokens.used}
              limit={overview.tokens.limit}
              testId="sidebar-usage-tokens"
            />
            <p className="text-[11px]" style={{ color: "var(--v2-text-muted)" }}>
              المتبقي: {overview.tokens.remaining.toLocaleString("en-US")} من {overview.tokens.limit.toLocaleString("en-US")}
            </p>
          </div>
        </div>

        {/* Premium trial */}
        {trial?.eligible && (
          <div className="v2-glass-inset space-y-2 p-3" data-testid="sidebar-premium-trial">
            <MeterBar
              label="رسائل التجربة المميزة"
              used={trial.used}
              limit={trial.limit}
              testId="sidebar-usage-premium-trial"
            />
            {trial.status === "AVAILABLE" && trial.enabled && onUsePremiumTrial && (
              <button
                type="button"
                disabled={disabled || premiumTrialSelected}
                onClick={onUsePremiumTrial}
                data-testid="sidebar-use-premium-trial"
                className="v2-glass-tap flex w-full items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-bold transition active:scale-[0.985] disabled:opacity-60"
                style={{
                  borderColor: "var(--v2-accent-gold-border)",
                  background: "var(--v2-accent-gold-bg)",
                  color: "var(--v2-accent-gold)",
                }}
              >
                <Sparkles size={14} aria-hidden="true" />
                <span>
                  {premiumTrialSelected
                    ? "سيُستخدم رصيد التجربة في رسالتك التالية"
                    : "استخدم رسالة تجريبية مميزة"}
                </span>
              </button>
            )}
          </div>
        )}

        {overview.billingNote && (
          <p className="text-[11px] leading-relaxed" style={{ color: "var(--v2-text-muted)" }} data-testid="sidebar-billing-status">
            {overview.billingNote}
          </p>
        )}

        {/* Actions (44px+ tap targets) */}
        <div className="flex flex-col gap-2">
          {onUpgrade && (
            <button
              type="button"
              disabled={disabled}
              onClick={onUpgrade}
              className="v2-glass-tap flex w-full items-center justify-center gap-1.5 rounded-2xl px-4 text-xs font-bold shadow-sm transition active:scale-[0.985] disabled:opacity-50"
              style={{
                background: "var(--v2-accent-primary)",
                color: "var(--v2-accent-primary-fg)",
              }}
            >
              <span>{upgradeLabel}</span>
              <ArrowUpRight size={15} aria-hidden="true" />
            </button>
          )}
          {onOpenInChat && (
            <button
              type="button"
              disabled={disabled}
              onClick={onOpenInChat}
              data-testid="sidebar-usage-open-chat"
              className="v2-glass-tap w-full rounded-2xl border px-4 text-xs font-semibold transition active:scale-[0.985] disabled:opacity-50"
              style={{
                borderColor: "var(--v2-glass-border)",
                background: "var(--v2-glass-bg-subtle)",
                color: "var(--v2-text-secondary)",
              }}
            >
              اعرض التفاصيل في المحادثة
            </button>
          )}
        </div>
      </div>
    </GlassCard3D>
  );
});
