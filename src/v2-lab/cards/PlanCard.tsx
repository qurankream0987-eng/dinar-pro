import { memo, useState } from "react";
import { Check, Sparkles } from "lucide-react";
import { GlassCard3D } from "./GlassCard3D";

/** Matches artifacts/dinar/src/features/ai/PlanRecommendationCard.tsx PlanRecommendation exactly. */
export type PlanRecommendation = {
  trigger: string;
  targetTier: string;
  title: string;
  reason: string;
  feature: string;
  limits: { label: string; value: string }[];
  limitsNote?: string;
  priceLabel: string;
  action:
    | { kind: "REGISTER"; label: string; href: string }
    | { kind: "SEND"; label: string; message: string };
  dismiss: { label: string; trigger: string };
  note: string;
};

export interface PlanCardProps {
  card: PlanRecommendation;
  active?: boolean;
  onSend?: (text: string) => void;
  /** Optional hook for standalone preview without calling /api/ai/plan-advisor/dismiss. */
  onDismiss?: (trigger: string, targetTier: string) => void;
}

export const PlanCard = memo(function PlanCard({
  card,
  active = false,
  onSend,
  onDismiss,
}: PlanCardProps) {
  const [state, setState] = useState<"OPEN" | "DISMISSING" | "DISMISSED">("OPEN");

  if (state === "DISMISSED") {
    return (
      <p
        className="mt-2 rounded-xl border px-3 py-2 text-xs"
        style={{
          borderColor: "var(--v2-glass-border)",
          background: "var(--v2-glass-bg-subtle)",
          color: "var(--v2-text-muted)",
        }}
        role="status"
        data-testid="plan-recommendation-dismissed"
      >
        تمام، لن أقترح هذا لمدة 7 أيام.
      </p>
    );
  }

  const dismiss = async () => {
    setState("DISMISSING");
    if (onDismiss) {
      onDismiss(card.dismiss.trigger, card.targetTier);
      setState("DISMISSED");
      return;
    }
    try {
      await fetch("/api/ai/plan-advisor/dismiss", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ trigger: card.dismiss.trigger, target: card.targetTier }),
      });
    } catch {
      // Hidden locally; server rate limit still holds.
    }
    setState("DISMISSED");
  };

  const countAction = () => {
    if (onDismiss) return; // Skip network beacon in standalone preview mode
    void fetch("/api/ai/plan-advisor/event", {
      method: "POST",
      credentials: "include",
      keepalive: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trigger: card.dismiss.trigger, target: card.targetTier, event: "ACTION" }),
    }).catch(() => undefined);
  };

  const href =
    card.action.kind === "REGISTER" && card.action.href.startsWith("/") && !card.action.href.startsWith("//")
      ? card.action.href
      : "/register";

  return (
    <GlassCard3D
      dir="rtl"
      tone="GOLD"
      ariaLabel="اقتراح باقة"
      testId="plan-recommendation"
      className="w-full max-w-[480px]"
      dataAttributes={{ "data-tier": card.targetTier }}
    >
      <div className="space-y-3 p-4 text-sm">
        {/* Header */}
        <header className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span
              className="grid size-9 shrink-0 place-items-center rounded-2xl border"
              style={{
                borderColor: "var(--v2-accent-gold-border)",
                background: "var(--v2-accent-gold-bg)",
                color: "var(--v2-accent-gold)",
              }}
              aria-hidden="true"
            >
              <Sparkles size={16} />
            </span>
            <h3 className="truncate text-[15px] font-bold" style={{ color: "var(--v2-text-primary)" }}>
              {card.title}
            </h3>
          </div>
          <span
            className="rounded-full border px-2.5 py-1 text-xs font-bold tabular-nums"
            style={{
              borderColor: "var(--v2-accent-gold-border)",
              background: "var(--v2-accent-gold-bg)",
              color: "var(--v2-accent-gold)",
            }}
            dir="auto"
          >
            {card.priceLabel}
          </span>
        </header>

        <p className="break-words text-xs leading-relaxed" style={{ color: "var(--v2-text-secondary)" }} data-testid="plan-recommendation-reason">
          {card.reason}
        </p>

        <p className="break-words text-sm font-semibold" style={{ color: "var(--v2-text-primary)" }}>
          {card.feature}
        </p>

        {card.limits.length > 0 && (
          <ul className="v2-glass-inset space-y-1.5 p-3" data-testid="plan-recommendation-limits">
            {card.limits.map((limit) => (
              <li key={limit.label} className="flex items-center justify-between gap-2 text-xs">
                <span className="inline-flex items-center gap-1.5" style={{ color: "var(--v2-text-secondary)" }}>
                  <Check size={14} style={{ color: "var(--v2-tone-success-fg)" }} aria-hidden="true" />
                  <span>{limit.label}</span>
                </span>
                <span className="font-bold tabular-nums" style={{ color: "var(--v2-text-primary)" }} dir="auto">
                  {limit.value}
                </span>
              </li>
            ))}
          </ul>
        )}

        {card.limitsNote && (
          <p className="text-[11.5px]" style={{ color: "var(--v2-text-muted)" }}>
            {card.limitsNote}
          </p>
        )}

        <p className="text-[11.5px]" style={{ color: "var(--v2-text-muted)" }}>
          {card.note}
        </p>

        {/* Actions (44px+ tap targets) */}
        <div className="flex flex-wrap gap-2 pt-0.5">
          {card.action.kind === "REGISTER" ? (
            <a
              href={href}
              onClick={countAction}
              data-testid="plan-recommendation-action"
              className="v2-glass-tap inline-flex flex-1 items-center justify-center rounded-2xl px-4 text-xs font-bold shadow-sm transition active:scale-[0.985]"
              style={{
                background: "var(--v2-accent-primary)",
                color: "var(--v2-accent-primary-fg)",
              }}
            >
              {card.action.label}
            </a>
          ) : (
            active &&
            onSend && (
              <button
                type="button"
                data-testid="plan-recommendation-action"
                onClick={() => {
                  countAction();
                  onSend((card.action as { kind: "SEND"; message: string }).message);
                }}
                className="v2-glass-tap inline-flex flex-1 items-center justify-center rounded-2xl px-4 text-xs font-bold shadow-sm transition active:scale-[0.985]"
                style={{
                  background: "var(--v2-accent-primary)",
                  color: "var(--v2-accent-primary-fg)",
                }}
              >
                {card.action.label}
              </button>
            )
          )}

          <button
            type="button"
            disabled={state === "DISMISSING"}
            onClick={() => void dismiss()}
            data-testid="plan-recommendation-dismiss"
            className="v2-glass-tap rounded-2xl border px-4 text-xs font-semibold transition active:scale-[0.985] disabled:opacity-50"
            style={{
              borderColor: "var(--v2-glass-border)",
              background: "var(--v2-glass-bg-subtle)",
              color: "var(--v2-text-secondary)",
            }}
          >
            {card.dismiss.label}
          </button>
        </div>
      </div>
    </GlassCard3D>
  );
});
