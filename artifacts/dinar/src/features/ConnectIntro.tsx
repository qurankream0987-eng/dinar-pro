import { CalendarDays, PackageSearch, ShoppingBag, Truck } from "lucide-react";
import { Button } from "@/ui/Button";

const SERVES = [
  { icon: ShoppingBag, label: "مبيعات وطلبات" },
  { icon: CalendarDays, label: "حجوزات ومواعيد" },
  { icon: Truck, label: "توصيل ومتابعة" },
  { icon: PackageSearch, label: "بحث ذكي في منتجاتك" },
] as const;

const goTo = (selector: string, focus = false) => {
  const target = document.querySelector<HTMLElement>(selector);
  if (!target) return;
  const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "center" });
  if (focus) target.focus({ preventScroll: true });
};

/** The opening card of the Connect page (neon look). Its buttons lead to the page's own steps. */
export function ConnectIntro() {
  return (
    <header className="connect-intro" data-testid="connect-intro">
      <span className="connect-intro-badge">متاح الآن</span>
      <h1>جاسم <span>Connect</span></h1>
      <p>اربط متجرك أو نشاطك ليجده الناس داخل محادثة جاسم، ويتعاملوا مع نظامك مباشرة.</p>
      <ul aria-label="ما الذي يمكن ربطه">
        {SERVES.map(({ icon: Icon, label }) => (
          <li key={label}><Icon aria-hidden="true" />{label}</li>
        ))}
      </ul>
      <div className="connect-intro-actions">
        <Button variant="gold" onClick={() => goTo('[data-testid="connect-universal-wizard"] input', true)} data-testid="connect-intro-start">ربط نشاطي الآن</Button>
        <Button variant="secondary" onClick={() => goTo("#connect-steps")} data-testid="connect-intro-more">معرفة المزيد</Button>
      </div>
    </header>
  );
}
