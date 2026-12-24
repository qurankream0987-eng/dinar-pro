import { useState, useSyncExternalStore } from "react";
import { Download, Smartphone } from "lucide-react";
import { currentInstallState, installApp, onInstallChange } from "@/lib/app-install";

const IOS_STEPS = "على iPhone وiPad: اضغط زر المشاركة في المتصفح، ثم «إضافة إلى الشاشة الرئيسية».";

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
          {IOS_STEPS} الإشعارات تعمل بعد الإضافة وفتح جاسم من أيقونته.
        </p>
      )}
    </section>
  );
}

/** Welcome screen on a phone: a small round button that installs Jassim, or shows the iPhone steps. Gone once installed. */
export function InstallAppButton({ state: given }: { state?: ReturnType<typeof currentInstallState> }) {
  const live = useSyncExternalStore(onInstallChange, currentInstallState, () => "HIDDEN" as const);
  const [steps, setSteps] = useState(false);
  const state = given ?? live;
  if (state === "HIDDEN") return null;
  const ios = state === "IOS_STEPS";
  return (
    <div className="home-install">
      <button type="button" className="pressable" aria-label="ثبّت جاسم كتطبيق على هاتفك" title="ثبّت جاسم" data-testid="home-install"
        aria-expanded={ios ? steps : undefined} onClick={() => (ios ? setSteps(!steps) : void installApp())}>
        <Download aria-hidden="true" />
      </button>
      {ios && steps && <p role="status">{IOS_STEPS}</p>}
    </div>
  );
}
