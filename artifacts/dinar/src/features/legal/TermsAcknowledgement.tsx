import { Link } from "wouter";

const linkClass = "font-semibold text-primary underline-offset-2 hover:underline";

/**
 * The one sign-up acknowledgement shown by every registration method (phone and Google): agreement to
 * all of Jassim's policies (owner decision 2026-12-24). Optional choices (voice, cross-conversation
 * memory, marketing, interest-based ads) are never bundled here: each is asked on its own.
 */
export function TermsAcknowledgementText() {
  return (
    <span data-testid="terms-acknowledgement">
      أقر بأنني قرأت وأوافق على{" "}
      <Link href="/terms" className={linkClass}>شروط الاستخدام</Link>
      {" "}و<Link href="/privacy" className={linkClass}>سياسة الخصوصية</Link>
      {" "}و<Link href="/policies/disputes-refunds" className={linkClass}>سياسة الإلغاء والاسترجاع</Link>
      {" "}و<Link href="/policies" className={linkClass}>بقية سياسات جاسم</Link>.
    </span>
  );
}
