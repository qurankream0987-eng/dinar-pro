import { memo, useState } from "react";
import { CheckCircle2, Clock, Handshake, ShieldAlert } from "lucide-react";
import { GlassCard3D, type GlassTone } from "./GlassCard3D";

export interface DealMethodView {
  code: string;
  label: string;
  kind: "DIRECT" | "COD";
  available?: boolean;
  reason?: string;
}

export interface DealTermsView {
  current: {
    version: number;
    status: "PROPOSED" | "AGREED" | "SUPERSEDED" | "CANCELLED";
    statusLabel: string;
    lines: { key: string; label: string; value: string }[];
    proposedBy: "BUYER" | "SELLER";
    approvals: { buyer: boolean; seller: boolean };
    awaiting: ("BUYER" | "SELLER")[];
    outdated: boolean;
    agreedAt: string | null;
  } | null;
  previousVersion: number | null;
  changes: { key: string; label: string; before: string; after: string }[];
  actions: string[];
  hint: string | null;
  notice: string;
}

export interface DealCardData {
  kind: "DEAL_CARD";
  termsOnly?: boolean;
  orderId: string;
  orderReference: string;
  viewerRole: "BUYER" | "SELLER";
  status: string;
  statusLabel: string;
  countryName: string;
  currency: string;
  title: string;
  imageUrl: string | null;
  sellerName: string;
  buyerName: string | null;
  items: { title: string; quantity: number; unitPrice: string | null; total: string | null }[];
  quantity: number;
  subtotal: string;
  total: string;
  delivery: { method: string; status: string } | null;
  acceptedMethods: DealMethodView[];
  proposal: { code: string; label: string; by: "BUYER" | "SELLER"; awaiting: "BUYER" | "SELLER" } | null;
  agreedMethod: DealMethodView | null;
  approvals: { seller: boolean; buyer: boolean };
  instructions: null;
  instructionsAvailable?: boolean;
  instructionsState: "SHARED" | "NOT_SHARED_YET" | "SELLER_TO_PROVIDE" | "NOT_APPLICABLE";
  instructionFields?: string[];
  cod: { amountDue: string; currency: string; collected: boolean } | null;
  payment: { verification: "NONE" | "UNVERIFIED_BUYER_CLAIM" | "SELLER_ATTESTED"; platformVerified: false };
  actions: string[];
  terms?: DealTermsView;
  commission: {
    amount: string;
    state: "NONE" | "DUE_ON_COMPLETION" | "RECORDED_AS_DUE";
    collected: false;
    note: string;
    sellerNetBeforeOtherCosts: string;
  } | null;
  notice: string;
}

/** Matches artifacts/dinar/src/features/ai/DealCardPanel.tsx props exactly. */
export interface DealCardProps {
  card: DealCardData;
  active: boolean;
  onSend?: (text: string) => void;
  dir?: "rtl" | "ltr";
}

function dealTone(status: string): GlassTone {
  if (["SELLER_CONFIRMED_RECEIPT", "COD_COLLECTED", "COMPLETED"].includes(status)) return "SUCCESS";
  if (["CANCELLED", "DISPUTED"].includes(status)) return "DANGER";
  if (["AWAITING_PAYMENT", "COD_PENDING_DELIVERY", "BUYER_REPORTED_PAID"].includes(status)) return "INFO";
  return "WARNING";
}

function badgeStyle(tone: GlassTone) {
  switch (tone) {
    case "SUCCESS":
      return { color: "var(--v2-tone-success-fg)", background: "var(--v2-tone-success-bg)", borderColor: "var(--v2-tone-success-border)" };
    case "DANGER":
      return { color: "var(--v2-tone-danger-fg)", background: "var(--v2-tone-danger-bg)", borderColor: "var(--v2-tone-danger-border)" };
    case "INFO":
      return { color: "var(--v2-tone-info-fg)", background: "var(--v2-tone-info-bg)", borderColor: "var(--v2-tone-info-border)" };
    default:
      return { color: "var(--v2-tone-warning-fg)", background: "var(--v2-tone-warning-bg)", borderColor: "var(--v2-tone-warning-border)" };
  }
}

export const DealCard = memo(function DealCard({
  card,
  active,
  onSend,
  dir = "rtl",
}: DealCardProps) {
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const tone = dealTone(card.status);
  const ref = card.orderReference.toLowerCase();
  const can = (action: string) => active && Boolean(onSend) && card.actions.includes(action);
  const viewerLabel = card.viewerRole === "SELLER" ? "أنت البائع" : "أنت المشتري";
  const currentTerms = card.terms?.current;
  const agreedTerms = currentTerms?.status === "AGREED" && !currentTerms.outdated;

  return (
    <GlassCard3D
      dir={dir}
      tone={tone}
      ariaLabel={`تفاصيل الصفقة ${card.orderReference}`}
      testId="deal-card-panel"
      className="w-full max-w-[520px]"
    >
      <div className="space-y-3 p-4 text-sm">
        {/* Header */}
        <header className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className="grid size-10 shrink-0 place-items-center rounded-2xl border"
              style={badgeStyle(tone)}
              aria-hidden="true"
            >
              <Handshake size={18} />
            </span>
            <div className="min-w-0">
              <h3 className="truncate text-[15px] font-bold" style={{ color: "var(--v2-text-primary)" }}>
                {card.title}
              </h3>
              <p className="mt-0.5 text-xs" style={{ color: "var(--v2-text-muted)" }}>
                <span dir="ltr">#{card.orderReference}</span> · {viewerLabel}
              </p>
            </div>
          </div>
          <span
            role="status"
            className="inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-semibold"
            style={badgeStyle(tone)}
          >
            {tone === "SUCCESS" ? <CheckCircle2 size={12} aria-hidden="true" /> : <Clock size={12} aria-hidden="true" />}
            {card.statusLabel}
          </span>
        </header>

        {/* Summary facts */}
        <dl className="v2-glass-inset grid grid-cols-2 gap-2.5 p-3">
          <div>
            <dt className="text-[11px]" style={{ color: "var(--v2-text-muted)" }}>الإجمالي</dt>
            <dd className="text-base font-extrabold tabular-nums" style={{ color: "var(--v2-accent-gold)" }} dir="ltr">
              {card.total} {card.currency}
            </dd>
          </div>
          <div>
            <dt className="text-[11px]" style={{ color: "var(--v2-text-muted)" }}>الكمية</dt>
            <dd className="text-sm font-bold tabular-nums" style={{ color: "var(--v2-text-primary)" }}>
              {card.quantity}
            </dd>
          </div>
          <div>
            <dt className="text-[11px]" style={{ color: "var(--v2-text-muted)" }}>البائع</dt>
            <dd className="truncate text-xs font-semibold" style={{ color: "var(--v2-text-primary)" }}>{card.sellerName}</dd>
          </div>
          {card.buyerName && (
            <div>
              <dt className="text-[11px]" style={{ color: "var(--v2-text-muted)" }}>المشتري</dt>
              <dd className="truncate text-xs font-semibold" style={{ color: "var(--v2-text-primary)" }}>{card.buyerName}</dd>
            </div>
          )}
        </dl>

        {/* Approvals */}
        <div className="grid grid-cols-2 gap-2 text-xs">
          {(["SELLER", "BUYER"] as const).map((role) => {
            const approved = role === "SELLER" ? card.approvals.seller : card.approvals.buyer;
            return (
              <div
                key={role}
                className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2"
                style={approved ? badgeStyle("SUCCESS") : { borderColor: "var(--v2-glass-border)", background: "var(--v2-glass-bg-subtle)", color: "var(--v2-text-secondary)" }}
              >
                <span className="font-semibold">{role === "SELLER" ? "البائع" : "المشتري"}</span>
                <span className="text-[11px] font-bold">{approved ? "وافق" : "بانتظار"}</span>
              </div>
            );
          })}
        </div>

        {/* Payment methods selector (if not terms-only) */}
        {!card.termsOnly && card.acceptedMethods.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xs font-semibold" style={{ color: "var(--v2-text-primary)" }}>وسائل الدفع المقبولة</p>
            <div className="flex flex-wrap gap-2">
              {card.acceptedMethods.map((method) => {
                const chosen = card.agreedMethod?.code === method.code || selectedCode === method.code;
                return (
                  <button
                    key={method.code}
                    type="button"
                    disabled={!active || method.available === false}
                    onClick={() => {
                      setSelectedCode(method.code);
                      onSend?.(`أقترح الدفع عبر ${method.label} للطلب ${ref}`);
                    }}
                    className="v2-glass-tap rounded-xl border px-3 text-xs font-semibold transition active:scale-[0.98] disabled:opacity-50"
                    style={
                      chosen
                        ? {
                            borderColor: "var(--v2-accent-gold-border)",
                            background: "var(--v2-accent-gold-bg)",
                            color: "var(--v2-text-primary)",
                          }
                        : {
                            borderColor: "var(--v2-glass-border)",
                            background: "var(--v2-glass-bg-subtle)",
                            color: "var(--v2-text-secondary)",
                          }
                    }
                  >
                    {method.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Consolidated Agreement Terms */}
        {currentTerms && (
          <div
            data-testid="deal-terms"
            data-terms-status={currentTerms.status}
            className="v2-glass-inset space-y-2 p-3"
            style={agreedTerms ? { borderColor: "var(--v2-tone-success-border)" } : undefined}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold" style={{ color: "var(--v2-text-primary)" }}>
                الاتفاق النهائي · النسخة {currentTerms.version}
              </p>
              <span
                role="status"
                data-testid="deal-terms-status"
                className="rounded-full border px-2 py-0.5 text-[11px] font-semibold"
                style={badgeStyle(agreedTerms ? "SUCCESS" : "WARNING")}
              >
                {currentTerms.statusLabel}
              </span>
            </div>
            <dl className="grid grid-cols-1 gap-1.5 text-xs sm:grid-cols-2">
              {currentTerms.lines.map((line) => (
                <div key={line.key} className="min-w-0">
                  <dt style={{ color: "var(--v2-text-muted)" }}>{line.label}</dt>
                  <dd className="font-semibold [overflow-wrap:anywhere]" style={{ color: "var(--v2-text-primary)" }}>
                    <bdi>{line.value}</bdi>
                  </dd>
                </div>
              ))}
            </dl>
            {can("APPROVE_TERMS") && (
              <button
                type="button"
                onClick={() => onSend?.(`أوافق على الاتفاق نسخة ${currentTerms.version} ${ref}`)}
                className="v2-glass-tap w-full rounded-xl px-4 text-xs font-bold transition active:scale-[0.985]"
                style={{
                  background: "var(--v2-accent-primary)",
                  color: "var(--v2-accent-primary-fg)",
                }}
              >
                أوافق على النسخة {currentTerms.version}
              </button>
            )}
          </div>
        )}

        {/* Primary Deal Actions (44px+ tap targets) */}
        {(can("ACCEPT_PROPOSAL") || can("REJECT_PROPOSAL") || can("CONFIRM_RECEIPT")) && (
          <div className="flex flex-wrap gap-2">
            {can("ACCEPT_PROPOSAL") && (
              <button
                type="button"
                onClick={() => onSend?.(`أوافق على طريقة الدفع المقترحة للطلب ${ref}`)}
                className="v2-glass-tap flex-1 rounded-xl px-4 text-xs font-bold transition active:scale-[0.985]"
                style={{ background: "var(--v2-accent-primary)", color: "var(--v2-accent-primary-fg)" }}
              >
                قبول المقترح
              </button>
            )}
            {can("CONFIRM_RECEIPT") && (
              <button
                type="button"
                onClick={() => onSend?.(`أؤكد استلام المبلغ للطلب ${ref}`)}
                className="v2-glass-tap flex-1 rounded-xl border px-4 text-xs font-bold transition active:scale-[0.985]"
                style={badgeStyle("SUCCESS")}
              >
                تأكيد استلام المبلغ
              </button>
            )}
            {can("REJECT_PROPOSAL") && (
              <button
                type="button"
                onClick={() => onSend?.(`أرفض طريقة الدفع المقترحة للطلب ${ref}`)}
                className="v2-glass-tap rounded-xl border px-4 text-xs font-semibold transition active:scale-[0.985]"
                style={{ borderColor: "var(--v2-glass-border)", color: "var(--v2-text-secondary)" }}
              >
                رفض
              </button>
            )}
          </div>
        )}

        {/* Trust notice */}
        <p className="flex items-start gap-1.5 text-[11px] leading-relaxed" style={{ color: "var(--v2-text-muted)" }}>
          <ShieldAlert size={13} className="mt-0.5 shrink-0" aria-hidden="true" />
          <span>{card.notice}</span>
        </p>
      </div>
    </GlassCard3D>
  );
});
