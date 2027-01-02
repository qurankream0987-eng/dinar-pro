/**
 * Contact-first release — «تواصل مع البائع» replaces add-to-cart and buy-now.
 *
 * A guest asks the server too (owner option A, 2026-12-20): while visitor contact is on, the card
 * shows numbers only when the seller separately consented to visitors; otherwise it says so and
 * offers asking Jassim here or a free sign-up to message the seller. While it is off (401) the guest
 * is sent to sign in, as before. A signed-in buyer asks the server (POST /listings/:id/contact), which checks consent and the
 * publication rules and returns only the seller's consented numbers; each is a tel: link. Nothing
 * is added to a cart, ordered or paid: the two parties agree directly.
 */
import { useState } from "react";
import { useLocation } from "wouter";
import { useContactListingSeller } from "@workspace/api-client-react";
import { Button } from "@/ui/Button";
import { CopyPhoneButton } from "@/ui/CopyPhoneButton";
import type { ListingAcceptedPayments } from "@workspace/api-client-react";
import { PaymentAndContactSection } from "./PaymentAndContactSection";

type ContactCard = {
  listingId: string;
  sellerName: string;
  unitPrice: string | null;
  currency: string;
  phones: Array<{ e164: string; display: string }>;
  whatsapp: string | null;
  phoneVerified: boolean;
  /** Visitor answers only: false when the seller did not consent to show numbers to visitors. */
  numbersShown?: boolean;
  note?: string | null;
};

const whatsappHref = (phone: string) => `https://wa.me/${phone.replace(/[^\d]/g, "")}`;

export function ContactSellerAction({
  listingId,
  sellerName,
  signedIn,
  onMessage,
  acceptedPayments,
  ordersHere,
}: {
  listingId: string;
  sellerName: string;
  signedIn: boolean;
  /** Opens a Jassim message to the seller (the existing inquiry) where the page offers it. */
  onMessage?: () => void;
  /** The payment methods the seller declared (shown as declared; none is ever invented). */
  acceptedPayments?: ListingAcceptedPayments;
  /** The listing can be ordered in Jassim, where the buyer picks how to pay. */
  ordersHere?: boolean;
}) {
  const [, navigate] = useLocation();
  const [card, setCard] = useState<ContactCard | null>(null);
  const [error, setError] = useState<string | null>(null);
  const contact = useContactListingSeller();
  const signIn = `/login?next=${encodeURIComponent(`/listings/${listingId}`)}`;

  const reveal = () => {
    setError(null);
    contact.mutate(
      { id: listingId },
      {
        onSuccess: (data) => setCard(data as unknown as ContactCard),
        onError: (failure) => {
          if (!signedIn && (failure as { status?: number }).status === 401) {
            navigate(signIn);
            return;
          }
          setError("تعذّر عرض رقم البائع لهذا العرض الآن. لم يُعرض أي رقم.");
        },
      },
    );
  };

  return (
    <PaymentAndContactSection {...(acceptedPayments ? { acceptedPayments } : {})} ordersHere={ordersHere}>
    <div className="space-y-2" data-testid="contact-seller">
      {!card && (
        <Button block size="lg" onClick={reveal} disabled={contact.isPending} data-testid="button-contact-seller">
          تواصل مع البائع
        </Button>
      )}
      {card && card.numbersShown === false && (
        <div className="space-y-2 rounded-2xl border border-border/85 bg-card/95 p-4" data-testid="contact-seller-visitor-hidden">
          <p className="text-sm">{card.note}</p>
          <Button block variant="secondary" onClick={() => navigate(signIn)} data-testid="button-contact-seller-sign-up">
            سجّل مجاناً لمراسلة البائع
          </Button>
        </div>
      )}
      {card && card.numbersShown !== false && (
        <div className="space-y-2 rounded-2xl border border-border/85 bg-card/95 p-4" data-testid="contact-seller-card" data-verified={card.phoneVerified ? "true" : "false"}>
          <p className="text-sm font-bold">أرقام {sellerName}</p>
          <div className="flex flex-wrap gap-2">
            {card.phones.map((phone, index) => (
              <span key={phone.e164} className="inline-flex items-center gap-1">
                <a
                  href={`tel:${phone.e164}`}
                  dir="ltr"
                  aria-label={`اتصل بالبائع ${sellerName} على ${phone.display}`}
                  className="rounded-lg bg-primary-soft px-3 py-2 text-sm font-semibold text-primary-soft-foreground"
                  data-testid={`contact-seller-phone-${index + 1}`}
                >
                  {phone.display}
                </a>
                <CopyPhoneButton phone={phone.e164} display={phone.display} variant="ghost" testId={`contact-seller-phone-${index + 1}-copy`} />
              </span>
            ))}
            {card.whatsapp && (
              <a href={whatsappHref(card.whatsapp)} target="_blank" rel="noopener noreferrer" className="rounded-lg border border-border px-3 py-2 text-sm font-semibold" data-testid="contact-seller-whatsapp">
                واتساب
              </a>
            )}
          </div>
          {/* Owner rule: a number is never labelled verified («موثق»); Jassim does not verify numbers. */}
          <p className="text-xs text-muted-foreground" data-testid="contact-seller-number-source">رقم التواصل الذي اعتمده البائع لهذا العرض. جاسم لا يتحقق من الأرقام.</p>
          <p className="text-xs text-muted-foreground" data-testid="contact-seller-note">
            تتفق مع البائع مباشرة على السعر والكمية وطريقة الدفع والتسليم. جاسم لا يستلم مالًا ولا يضمن التسليم، ولم يُنشأ طلب.
          </p>
        </div>
      )}
      {onMessage && (
        <Button block variant="secondary" onClick={onMessage} data-testid="button-message-seller">
          راسل البائع عبر جاسم
        </Button>
      )}
      {error && <p role="alert" className="text-sm text-destructive" data-testid="contact-seller-error">{error}</p>}
    </div>
    </PaymentAndContactSection>
  );
}
