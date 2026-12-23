import { Button, buttonClass } from "@/ui/Button";

/**
 * The store's own page inside a card (DINAR_CONNECT_INLINE_CHECKOUT), shown only when the server found
 * that the store allows framing. Cross-origin: Jassim reads nothing from it, and the payment goes
 * to the store directly. The window link is always there.
 */
export function InlineCheckoutFrame({ path, label, onClose }: { path: string; label: string; onClose: () => void }) {
  return (
    <div className="mt-2 min-w-0 max-w-full space-y-2" data-testid="connect-inline-checkout">
      <iframe
        src={path}
        title={`${label} — صفحة المتجر`}
        className="h-[70vh] max-h-[640px] w-full rounded-lg border bg-white"
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-top-navigation-by-user-activation"
        referrerPolicy="no-referrer"
      />
      <p className="text-xs text-muted-foreground">هذه صفحة المتجر نفسه، والدفع فيها يذهب إلى المتجر مباشرة. جاسم لا يرى بيانات بطاقتك.</p>
      <div className="flex flex-wrap gap-2">
        <a href={path} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className={buttonClass("secondary", "sm")} data-testid="connect-inline-window">
          لا تظهر الصفحة؟ افتحها في نافذة
        </a>
        <Button type="button" size="sm" variant="ghost" onClick={onClose}>أغلق صفحة المتجر</Button>
      </div>
    </div>
  );
}
