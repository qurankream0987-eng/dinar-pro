import { useState } from "react";
import { api } from "@/account/Account";
import { Button } from "@/ui/Button";
import { CONNECT_PARTICIPATION_MODES, CONNECT_PARTICIPATION_MODE_LABELS, type ConnectParticipationMode } from "@workspace/api-zod/connect-platform";
import type { ConnectOwnPartner, ConnectRun, ConnectModeCapability as Capability } from "./connect-own-partner";

/** What each mode means, in the merchant's words; the server decides what is actually enabled. */
const MODE_EXPLANATIONS: Record<ConnectParticipationMode, string> = {
  SELL_INSIDE_DINAR:
    "تعرض منتجاتك كإعلانات جاسم، ويتم الطلب والدفع داخل جاسم (الدفع حاليًا محاكاة). يتطلب توثيق النشاط واعتماد الحساب.",
  BUY_ON_MERCHANT_WEBSITE:
    "تظهر منتجات موقعك في جاسم، ويُكمل المشتري الشراء في موقعك. يتطلب إثبات ملكية الموقع وموصل كتالوج معتمد. النقرة ليست بيعًا ولا تُحتسب عمولة إلا باتفاق مقبول وتحويل موثّق.",
  HYBRID:
    "تجمع الطريقتين: إعلانات داخل جاسم وعروض تُشترى من موقعك. لكل طريقة متطلباتها، وتُفعّل كل واحدة وحدها عند استيفائها.",
};
function ModeChoice({ value, onChange, name }: { value: ConnectParticipationMode; onChange: (mode: ConnectParticipationMode) => void; name: string }) {
  return (
    <fieldset className="space-y-2" data-testid={`connect-mode-choice-${name}`}>
      <legend className="font-semibold">طريقة المشاركة في جاسم Connect</legend>
      {CONNECT_PARTICIPATION_MODES.map((mode) => (
        <label key={mode} className="pressable flex min-h-11 cursor-pointer items-start gap-3 rounded-2xl border border-border/85 bg-card/90 p-3.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] transition has-[:checked]:border-amber-400/80 has-[:checked]:bg-amber-500/10 has-[:checked]:ring-1 has-[:checked]:ring-amber-400/30">
          <input
            type="radio"
            name={name}
            value={mode}
            checked={value === mode}
            onChange={() => onChange(mode)}
            className="mt-1 size-4 shrink-0"
            data-testid={`connect-mode-${mode}`}
          />
          <span className="min-w-0">
            <span className="block font-medium">{CONNECT_PARTICIPATION_MODE_LABELS[mode]}</span>
            <span className="block text-sm text-muted-foreground">{MODE_EXPLANATIONS[mode]}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
function CapabilityLine({ label, capability, testId }: { label: string; capability: Capability; testId: string }) {
  return (
    <li data-testid={testId} data-enabled={capability.enabled ? "true" : "false"} className="space-y-1">
      <span className="font-medium">{label}: </span>
      <span>{capability.enabled ? "مفعّل" : capability.included === false ? "غير مشمول في وضعك" : "غير مفعّل بعد"}</span>
      {!capability.enabled && capability.requirements.length > 0 && (
        <ul className="list-disc ps-5 text-sm text-muted-foreground">
          {capability.requirements.map((item) => <li key={item}>{item}</li>)}
        </ul>
      )}
    </li>
  );
}
/** Where the business's customers buy; changed only by the owner's own save. */
export function ConnectModePanel({ partner, busy, run }: { partner: ConnectOwnPartner; busy: boolean; run: ConnectRun }) {
  const [modeDraft, setModeDraft] = useState<ConnectParticipationMode | null>(null);
  return (
    <section className="space-y-3 rounded-xl border p-4" data-testid="connect-mode-panel">
      <h2 className="font-bold">وضع المشاركة</h2>
      <p data-testid="connect-mode-current" data-mode={partner.participationMode}>
        الوضع الحالي: {partner.participationMode ? CONNECT_PARTICIPATION_MODE_LABELS[partner.participationMode] : "غير معروف"}
      </p>
      {partner.participation && (
        <ul className="space-y-2" aria-label="ما يتيحه وضعك الآن">
          <CapabilityLine label="الشراء من موقعك" capability={partner.participation.externalPurchase} testId="connect-cap-external" />
          <CapabilityLine label="البيع داخل جاسم" capability={partner.participation.internalSale} testId="connect-cap-internal" />
          <CapabilityLine label="الدفع داخل جاسم لمنتجات موقعك" capability={partner.participation.nativeCatalogCheckout} testId="connect-cap-native" />
        </ul>
      )}
      {["SUSPENDED", "REVOKED", "REJECTED"].includes(partner.status) ? (
        <p role="status">لا يمكن تغيير وضع المشاركة لحساب موقوف أو ملغى أو مرفوض.</p>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            const mode = modeDraft ?? partner.participationMode;
            if (!mode) return;
            void run(
              async () => {
                const saved = await api(`/connect/partners/${partner.id}/participation-mode`, "POST", { mode, expectedRevision: partner.revision });
                setModeDraft(null);
                return saved;
              },
              "حُفظ وضع المشاركة. لم يُحذف أي طلب أو اتفاق أو التزام مالي.",
            );
          }}
        >
          <ModeChoice name={`change-${partner.id}`} value={modeDraft ?? partner.participationMode ?? "BUY_ON_MERCHANT_WEBSITE"} onChange={setModeDraft} />
          <Button type="submit" disabled={busy || !modeDraft || modeDraft === partner.participationMode} data-testid="connect-mode-save">
            حفظ وضع المشاركة
          </Button>
        </form>
      )}
    </section>
  );
}
