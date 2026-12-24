import { useSyncExternalStore } from "react";
import { Smartphone } from "lucide-react";
import { currentInstallState, installApp, onInstallChange } from "@/lib/app-install";

/** Account page: puts Jassim on the home screen. Shown only where that is possible and not yet done. */
export function InstallAppCard({ state: given }: { state?: ReturnType<typeof currentInstallState> }) {
  const live = useSyncExternalStore(onInstallChange, currentInstallState, () => "HIDDEN" as const);
  const state = given ?? live;
  if (state === "HIDDEN") return null;
  return (
    <section className="mb-5 rounded-2xl border border-border/85 bg-card/95 p-4" data-testid="section-install-app">
      <div className="mb-2 flex items-center gap-2">
        <Smartphone className="h-4 w-4 text-primary" aria-hidden />
        <h3 className="text-sm font-semibold">جاسم على شاشتك الرئيسية</h3>
      </div>
      {state === "READY" ? (
        <>
          <p className="mb-3 text-xs leading-6 text-muted-foreground">يفتح كتطبيق مستقل، وتصلك إشعاراته إن فعّلتها.</p>
          <button type="button" onClick={() => void installApp()} data-testid="button-install-app"
            className="min-h-11 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground">
            تثبيت جاسم
          </button>
        </>
      ) : (
        <p className="text-xs leading-6 text-muted-foreground" data-testid="install-ios-steps">
          على iPhone وiPad: اضغط زر المشاركة في المتصفح، ثم «إضافة إلى الشاشة الرئيسية». الإشعارات تعمل بعد الإضافة وفتح جاسم من أيقونته.
        </p>
      )}
    </section>
  );
}
