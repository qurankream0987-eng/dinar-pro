/**
 * P2 — contact details the seller explicitly agreed to show (server field `sellerContact`).
 * The server sends it only to a signed-in buyer, only with the seller's consent; this panel never
 * derives a number from anything else. A number is never called verified (owner rule, JassimAI 1.0);
 * it is labelled as the number the seller approved. Jassim is not a party to payment.
 */
import type { ListingSellerContact } from "@workspace/api-client-react";

const whatsappHref = (phone: string) => `https://wa.me/${phone.replace(/[^\d]/g, "")}`;

export function SellerContactPanel({ contact, sellerName }: { contact: ListingSellerContact | undefined; sellerName: string }) {
  if (!contact || (!contact.phone && !contact.whatsapp)) return null;
  return (
    <div
      className="space-y-2 rounded-2xl border border-border/85 bg-card/95 p-4"
      data-testid="seller-contact-panel"
      data-verified={contact.phoneVerified ? "true" : "false"}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-bold">تواصل البائع</p>
        {/* Owner rule (JassimAI 1.0): a number is never labelled verified («موثق»). */}
        <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground" data-testid="seller-contact-verification">
          رقم اعتمده البائع
        </span>
      </div>
      <div className="flex flex-wrap gap-2">
        {contact.phone && (
          <a href={`tel:${contact.phone}`} dir="ltr" aria-label={`اتصل بالبائع ${sellerName}`} className="rounded-lg bg-primary-soft px-3 py-2 text-sm font-semibold text-primary-soft-foreground" data-testid="seller-contact-phone">
            {contact.phone}
          </a>
        )}
        {(contact.additionalPhones ?? []).map((phone, index) => (
          <a key={phone} href={`tel:${phone}`} dir="ltr" aria-label={`اتصل بالبائع ${sellerName} على رقم إضافي`} className="rounded-lg bg-primary-soft px-3 py-2 text-sm font-semibold text-primary-soft-foreground" data-testid={`seller-contact-phone-${index + 2}`}>
            {phone}
          </a>
        ))}
        {contact.whatsapp && (
          <a href={whatsappHref(contact.whatsapp)} target="_blank" rel="noopener noreferrer" aria-label={`واتساب البائع ${sellerName}`} className="rounded-lg border border-border px-3 py-2 text-sm font-semibold" data-testid="seller-contact-whatsapp">
            واتساب
          </a>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        أظهر البائع هذا التواصل بموافقته. الاتفاق والدفع يتمّان مباشرة بينكما؛ جاسم لا يستلم المال ولا يحتفظ به.
      </p>
    </div>
  );
}
