/**
 * JassimAI 1.0 — «الدفع والتواصل مع البائع». Jassim is a discovery and contact platform: it shows
 * the payment methods the SELLER declared and the seller's approved number, and nothing else.
 * Payment happens directly between buyer and seller, outside Jassim. Nothing here implies that a
 * payment happened, that Jassim received money, or that the deal is guaranteed. When the seller
 * declared no method none is invented.
 */
import type { ReactNode } from "react";
import type { ListingAcceptedPayments } from "@workspace/api-client-react";

const LABEL: Record<ListingAcceptedPayments["methods"][number], string> = {
  CASH: "نقدًا عند اللقاء",
  CLIQ: "كليك (CliQ)",
  BANK_TRANSFER: "تحويل بنكي",
  MOBILE_WALLET: "محفظة إلكترونية",
  OTHER: "طريقة أخرى",
};

export const NO_PAYMENT_DECLARED_TEXT = "لم يحدد البائع طريقة الدفع — اتفق معه مباشرة";

export function acceptedPaymentLabels(accepted: ListingAcceptedPayments | undefined): string[] {
  if (!accepted?.methods?.length) return [];
  return accepted.methods.map((method) => (method === "OTHER" && accepted.otherLabel ? accepted.otherLabel : LABEL[method] ?? method));
}

export function PaymentAndContactSection({ acceptedPayments, children }: { acceptedPayments?: ListingAcceptedPayments; children?: ReactNode }) {
  const labels = acceptedPaymentLabels(acceptedPayments);
  return (
    <section
      dir="rtl"
      aria-labelledby="payment-contact-heading"
      className="space-y-3 rounded-2xl border border-border/85 bg-card/95 p-4 text-start"
      data-testid="payment-contact-section"
    >
      <h2 id="payment-contact-heading" className="text-sm font-bold">الدفع والتواصل مع البائع</h2>
      <div data-testid="payment-methods">
        <p className="text-xs text-muted-foreground">طرق الدفع التي حددها البائع</p>
        {labels.length ? (
          <ul className="mt-1 flex flex-wrap gap-2" data-testid="payment-methods-list">
            {labels.map((label) => (
              <li key={label} className="rounded-lg bg-muted px-2.5 py-1 text-sm font-semibold">{label}</li>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-sm font-semibold" data-testid="payment-methods-undeclared">{NO_PAYMENT_DECLARED_TEXT}</p>
        )}
        {acceptedPayments?.note && (
          <p className="mt-2 text-sm" data-testid="payment-seller-note">
            <span className="text-xs text-muted-foreground">معلومة شاركها البائع: </span>
            <bdi>{acceptedPayments.note}</bdi>
          </p>
        )}
      </div>
      {children}
      <p className="text-xs text-muted-foreground" data-testid="payment-outside-jassim">
        الدفع يتم مباشرة بينك وبين البائع خارج جاسم. جاسم لا يستلم أي مبلغ ولا يضمن الصفقة.
      </p>
    </section>
  );
}
