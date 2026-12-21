import { memo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { BarChart3, CheckCircle2, Eye, Megaphone, ShieldCheck, Sparkles, Target, TrendingUp } from "lucide-react";
import { GlassCard3D } from "./GlassCard3D";

type GoSellTab = "MANDATE" | "OPPORTUNITIES" | "PREVIEW" | "ANALYTICS";

export interface GoSellOpportunityView {
  listingId: string;
  title: string;
  placementLabel: string;
  rationaleAr: string;
  demandBadge?: string | null;
}

/** Matches artifacts/dinar/src/features/ai/JassimGoSellCard.tsx JassimGoSellCardProps exactly. */
export interface JassimGoSellCardProps {
  merchantName: string;
  budgetLabel: string;
  durationLabel: string;
  opportunities: GoSellOpportunityView[];
  adHeadline: string;
  adBody: string;
  analytics?: {
    impressions: number;
    clicks: number;
    ctrLabel: string;
    attributedOrders: number;
  };
  onApproveMandate?: () => void;
}

const SPRING = { type: "spring" as const, stiffness: 360, damping: 30, mass: 0.8 };
const TABS: { id: GoSellTab; label: string; icon: typeof Sparkles }[] = [
  { id: "MANDATE", label: "التفويض", icon: ShieldCheck },
  { id: "OPPORTUNITIES", label: "الفرص", icon: Target },
  { id: "PREVIEW", label: "المعاينة", icon: Eye },
  { id: "ANALYTICS", label: "النتائج", icon: BarChart3 },
];

export const AdCard = memo(function AdCard({
  merchantName,
  budgetLabel,
  durationLabel,
  opportunities,
  adHeadline,
  adBody,
  analytics = { impressions: 0, clicks: 0, ctrLabel: "0%", attributedOrders: 0 },
  onApproveMandate,
}: JassimGoSellCardProps) {
  const [tab, setTab] = useState<GoSellTab>("MANDATE");
  const [enabledPlacements, setEnabledPlacements] = useState<string[]>([
    "FEATURED",
    "SPONSORED_SEARCH",
    "DEMAND_MATCH",
  ]);
  const reduced = useReducedMotion();
  const togglePlacement = (key: string) =>
    setEnabledPlacements((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));

  return (
    <GlassCard3D
      dir="rtl"
      tone="GOLD"
      ariaLabel="جاسم روح بيع لي — مدير التسويق الذكي"
      testId="jassim-go-sell-card"
      className="w-full max-w-[500px]"
    >
      {/* Header */}
      <header className="flex items-center justify-between gap-2 border-b border-amber-400/25 bg-gradient-to-l from-[#071830]/95 via-[#0f3063]/95 to-[#081d3b]/95 px-4 py-3.5 text-white">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="grid size-10 shrink-0 place-items-center rounded-2xl border border-amber-400/35 bg-amber-500/20 text-amber-300">
            <Megaphone size={18} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="truncate text-sm font-bold">جاسم روح بيع لي · Jassim Ads</h3>
            <p className="truncate text-[11.5px] text-blue-100/85">{merchantName}</p>
          </div>
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-400/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200">
          <Sparkles size={11} aria-hidden="true" /> تفويض ذكي
        </span>
      </header>

      {/* Tabs (44px tap targets) */}
      <div className="border-b px-3 py-2" style={{ borderColor: "var(--v2-glass-border)", background: "var(--v2-glass-bg-subtle)" }}>
        <div className="grid grid-cols-4 gap-1" role="tablist" aria-label="أقسام حملة جاسم روح بيع لي">
          {TABS.map(({ id, label, icon: Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(id)}
                data-testid={`gosell-tab-${id}`}
                className="v2-glass-tap relative flex items-center justify-center gap-1 rounded-xl px-1.5 text-[11.5px] font-semibold transition-colors"
                style={{ color: active ? "var(--v2-text-primary)" : "var(--v2-text-muted)" }}
              >
                {active && (
                  <motion.span
                    layoutId="v2-gosell-active-pill"
                    transition={reduced ? { duration: 0 } : SPRING}
                    className="absolute inset-0 rounded-xl border shadow-xs"
                    style={{
                      borderColor: "var(--v2-accent-gold-border)",
                      background: "var(--v2-glass-bg-elevated)",
                    }}
                  />
                )}
                <Icon size={13} className="relative z-10 shrink-0" style={active ? { color: "var(--v2-accent-gold)" } : undefined} aria-hidden="true" />
                <span className="relative z-10 truncate">{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Body */}
      <div className="p-4">
        <AnimatePresence mode="wait">
          <motion.div
            key={tab}
            initial={reduced ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduced ? undefined : { opacity: 0, y: -4 }}
            transition={{ duration: reduced ? 0 : 0.18, ease: [0.22, 1, 0.36, 1] }}
            className="space-y-3"
          >
            {tab === "MANDATE" && (
              <>
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="v2-glass-inset p-3">
                    <p className="text-[11px]" style={{ color: "var(--v2-text-muted)" }}>الحد الأقصى للميزانية</p>
                    <p className="mt-0.5 text-sm font-bold tabular-nums" style={{ color: "var(--v2-text-primary)" }}>
                      <bdi dir="ltr">{budgetLabel}</bdi>
                    </p>
                  </div>
                  <div className="v2-glass-inset p-3">
                    <p className="text-[11px]" style={{ color: "var(--v2-text-muted)" }}>مدة التفويض</p>
                    <p className="mt-0.5 text-sm font-bold" style={{ color: "var(--v2-text-primary)" }}>
                      {durationLabel}
                    </p>
                  </div>
                </div>

                <div className="space-y-2">
                  <p className="text-xs font-semibold" style={{ color: "var(--v2-text-primary)" }}>
                    القنوات المسموح لجاسم باستخدامها:
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {[
                      { id: "FEATURED", label: "إعلان مميز" },
                      { id: "SPONSORED_SEARCH", label: "نتائج البحث الممولة" },
                      { id: "DEMAND_MATCH", label: "مطابقة الطلبات" },
                      { id: "VIP_BANNER", label: "بانر VIP" },
                    ].map((p) => {
                      const on = enabledPlacements.includes(p.id);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          aria-pressed={on}
                          onClick={() => togglePlacement(p.id)}
                          className="v2-glass-tap inline-flex items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition active:scale-[0.98]"
                          style={
                            on
                              ? {
                                  borderColor: "var(--v2-accent-gold-border)",
                                  background: "var(--v2-accent-gold-bg)",
                                  color: "var(--v2-text-primary)",
                                }
                              : {
                                  borderColor: "var(--v2-glass-border)",
                                  background: "var(--v2-glass-bg-subtle)",
                                  color: "var(--v2-text-muted)",
                                }
                          }
                        >
                          {on && <CheckCircle2 size={14} style={{ color: "var(--v2-accent-gold)" }} aria-hidden="true" />}
                          <span>{p.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <p
                  className="flex items-start gap-2 rounded-xl border px-3 py-2.5 text-[11.5px] leading-relaxed"
                  style={{
                    borderColor: "var(--v2-tone-success-border)",
                    background: "var(--v2-tone-success-bg)",
                    color: "var(--v2-tone-success-fg)",
                  }}
                >
                  <ShieldCheck size={15} className="mt-0.5 shrink-0" aria-hidden="true" />
                  <span>لن ينفق جاسم أي مبلغ أو يطلق حملة خارج هذا التفويض، ولا تُكشف هوية أي مشترٍ أبدًا (عتبة الخصوصية ≥ 10).</span>
                </p>
              </>
            )}

            {tab === "OPPORTUNITIES" && (
              <div className="space-y-2.5">
                {opportunities.map((opp) => (
                  <div key={opp.listingId} className="v2-glass-inset p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-bold" style={{ color: "var(--v2-text-primary)" }}>{opp.title}</p>
                      <span
                        className="shrink-0 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold"
                        style={{
                          borderColor: "var(--v2-accent-gold-border)",
                          background: "var(--v2-accent-gold-bg)",
                          color: "var(--v2-accent-gold)",
                        }}
                      >
                        {opp.placementLabel}
                      </span>
                    </div>
                    <p className="mt-1 text-[11.5px] leading-relaxed" style={{ color: "var(--v2-text-secondary)" }}>
                      {opp.rationaleAr}
                    </p>
                    {opp.demandBadge && (
                      <p
                        className="mt-1.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-semibold"
                        style={{
                          background: "var(--v2-tone-success-bg)",
                          color: "var(--v2-tone-success-fg)",
                        }}
                      >
                        <TrendingUp size={11} aria-hidden="true" /> {opp.demandBadge}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}

            {tab === "PREVIEW" && (
              <div className="space-y-3">
                <div className="rounded-2xl border border-amber-400/40 bg-gradient-to-b from-[#0a2347] to-[#08172e] p-4 text-white shadow-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="rounded-full bg-amber-400 px-2.5 py-0.5 text-[10.5px] font-bold text-slate-950">
                      إعلان ممول
                    </span>
                    <span className="text-[11px] text-blue-100/80">{merchantName}</span>
                  </div>
                  <p className="mt-2.5 text-sm font-bold">{adHeadline}</p>
                  <p className="mt-1 text-xs leading-relaxed text-blue-100/85">{adBody}</p>
                </div>
                <button
                  type="button"
                  onClick={onApproveMandate}
                  data-testid="button-approve-gosell-mandate"
                  className="v2-glass-tap flex w-full items-center justify-center gap-2 rounded-2xl bg-gradient-to-l from-amber-500 to-amber-400 px-4 text-xs font-bold text-slate-950 shadow-sm transition hover:brightness-105 active:scale-[0.985]"
                >
                  <CheckCircle2 size={16} aria-hidden="true" />
                  <span>اعتماد المسودة والمتابعة لتأكيد الدفع</span>
                </button>
              </div>
            )}

            {tab === "ANALYTICS" && (
              <div className="space-y-2.5">
                <dl className="grid grid-cols-2 gap-2.5">
                  {[
                    { label: "مرات الظهور", value: analytics.impressions.toLocaleString("en") },
                    { label: "النقرات المؤهلة", value: analytics.clicks.toLocaleString("en") },
                    { label: "معدل النقر (CTR)", value: analytics.ctrLabel },
                    { label: "الطلبات المنسوبة", value: analytics.attributedOrders.toLocaleString("en") },
                  ].map((m) => (
                    <div key={m.label} className="v2-glass-inset p-3">
                      <dt className="text-[11px]" style={{ color: "var(--v2-text-muted)" }}>{m.label}</dt>
                      <dd className="mt-0.5 text-base font-extrabold tabular-nums" style={{ color: "var(--v2-text-primary)" }} dir="ltr">
                        {m.value}
                      </dd>
                    </div>
                  ))}
                </dl>
                <p className="text-[11px]" style={{ color: "var(--v2-text-muted)" }}>
                  الأرقام تعرض النتائج الفعلية الموثقة فقط؛ النقرة لا تُحتسب عملية بيع أبدًا.
                </p>
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>
    </GlassCard3D>
  );
});
