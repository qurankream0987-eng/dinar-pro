import { useState } from "react";
import { Sparkles } from "lucide-react";
import { Button } from "@/ui/Button";

/**
 * Contextual Plan Advisor: one server-built suggestion (reason, what the plan adds, approved limits
 * only, price) with «ليس الآن» always visible. No pay button and no countdown: the only actions are
 * free sign-up, sending «اعرض الباقات» (the same words a user could type) or dismissing.
 */
export type PlanRecommendation = {
  trigger: string;
  targetTier: string;
  title: string;
  reason: string;
  feature: string;
  limits: { label: string; value: string }[];
  limitsNote?: string;
  priceLabel: string;
  action: { kind: "REGISTER"; label: string; href: string } | { kind: "SEND"; label: string; message: string };
  dismiss: { label: string; trigger: string };
  note: string;
};

export function isPlanRecommendation(value: unknown): value is PlanRecommendation {
  const card = value as PlanRecommendation | undefined;
  return Boolean(
    card && typeof card === "object" && typeof card.title === "string" && typeof card.reason === "string" &&
      Array.isArray(card.limits) && card.action && typeof card.action.label === "string" && card.dismiss && typeof card.dismiss.trigger === "string",
  );
}

export function PlanRecommendationCard({ card, active = false, onSend }: { card: PlanRecommendation; active?: boolean; onSend?: (text: string) => void }) {
  const [state, setState] = useState<"OPEN" | "DISMISSING" | "DISMISSED">("OPEN");
  if (state === "DISMISSED")
    return <p className="mt-2 text-xs text-muted-foreground" role="status" data-testid="plan-recommendation-dismissed">تمام، لن أقترح هذا لمدة 7 أيام.</p>;
  const dismiss = async () => {
    setState("DISMISSING");
    try {
      await fetch("/api/ai/plan-advisor/dismiss", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ trigger: card.dismiss.trigger, target: card.targetTier }),
      });
    } catch {
      // Hidden here either way; the server's once-a-day limit still holds.
    }
    setState("DISMISSED");
  };
  // Counts only (PR-4): which card's action was used; no text, nothing about the conversation.
  const countAction = () => {
    void fetch("/api/ai/plan-advisor/event", {
      method: "POST",
      credentials: "include",
      keepalive: true,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ trigger: card.dismiss.trigger, target: card.targetTier, event: "ACTION" }),
    }).catch(() => undefined);
  };
  const href = card.action.kind === "REGISTER" && card.action.href.startsWith("/") && !card.action.href.startsWith("//") ? card.action.href : "/register";
  return (
    <section className="ai-surface mt-3 max-w-xl rounded-xl border border-border bg-card p-3 text-sm" aria-label="اقتراح باقة" data-testid="plan-recommendation" data-tier={card.targetTier}>
      <p className="inline-flex items-center gap-1.5 font-semibold">
        <Sparkles size={14} aria-hidden />
        {card.title}
        <span className="text-xs font-normal text-muted-foreground">— {card.priceLabel}</span>
      </p>
      <p className="mt-1 break-words text-muted-foreground" data-testid="plan-recommendation-reason">{card.reason}</p>
      <p className="mt-1 break-words">{card.feature}</p>
      {card.limits.length > 0 && (
        <ul className="mt-2 list-disc ps-5" data-testid="plan-recommendation-limits">
          {card.limits.map((limit) => (
            <li key={limit.label} className="break-words">{limit.label}: <span className="num">{limit.value}</span></li>
          ))}
        </ul>
      )}
      {card.limitsNote && <p className="mt-2 text-xs text-muted-foreground">{card.limitsNote}</p>}
      <p className="mt-2 text-xs text-muted-foreground">{card.note}</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {card.action.kind === "REGISTER" ? (
          <a href={href} onClick={countAction} className="inline-flex items-center rounded-lg bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground" data-testid="plan-recommendation-action">
            {card.action.label}
          </a>
        ) : (
          active && onSend && (
            <Button size="sm" variant="secondary" onClick={() => { countAction(); onSend((card.action as { message: string }).message); }} data-testid="plan-recommendation-action">
              {card.action.label}
            </Button>
          )
        )}
        <Button size="sm" variant="ghost" disabled={state === "DISMISSING"} onClick={() => void dismiss()} data-testid="plan-recommendation-dismiss">
          {card.dismiss.label}
        </Button>
      </div>
    </section>
  );
}
