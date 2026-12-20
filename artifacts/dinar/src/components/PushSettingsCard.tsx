import { useEffect, useState } from "react";
import { Bell, BellOff, Trash2 } from "lucide-react";
import { api } from "../account/Account";
import {
  enablePushFromUserAction,
  getPushConfig,
  listPushDevices,
  removePushDevice,
  subscribeForegroundPush,
  type PushClientConfig,
  type PushDevice,
} from "../push/pushClient";

const CATEGORY_LABELS: Record<string, string> = {
  ACCOUNT: "حسابك والخصوصية",
  TRUST: "الثقة والبلاغات",
  SUPPORT: "الدعم الفني",
  BUYER_INTEREST: "اهتمام المشترين",
  LISTINGS: "العروض والمنشورات",
  BILLING: "الاشتراكات والفواتير",
  DEALS: "محادثات الصفقات",
};

export function PushSettingsCard() {
  const [config, setConfig] = useState<PushClientConfig | null>(null);
  const [categories, setCategories] = useState<Record<string, boolean>>({});
  const [devices, setDevices] = useState<PushDevice[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [foregroundNotice, setForegroundNotice] = useState<{ title: string; body: string } | null>(null);

  async function refresh() {
    setLoading(true);
    try {
      const [cfg, prefs, devs] = await Promise.all([
        getPushConfig(),
        api("/push/preferences", "GET").catch(() => null) as Promise<{ enabled?: boolean; categories?: Record<string, boolean> } | null>,
        listPushDevices(),
      ]);
      setConfig(cfg);
      if (prefs?.categories) setCategories(prefs.categories);
      setDevices(devs);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    let unsub = () => {};
    void subscribeForegroundPush((n) => setForegroundNotice({ title: n.title, body: n.body })).then((fn) => {
      unsub = fn;
    });
    return () => unsub();
  }, []);

  async function handleEnablePush() {
    setBusy(true);
    setStatusMessage(null);
    try {
      const outcome = await enablePushFromUserAction();
      if (outcome === "ENABLED") {
        setStatusMessage("تم تفعيل إشعارات المتصفح لهذا الجهاز.");
        setDevices(await listPushDevices());
      } else if (outcome === "DENIED") {
        setStatusMessage("تم رفض إذن الإشعارات من المتصفح.");
      } else {
        setStatusMessage("الإشعارات غير مهيّأة حاليًا على هذا الخادم.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleCategory(category: string, enabled: boolean) {
    setBusy(true);
    try {
      const res = (await api("/push/preferences", "PUT", { [category]: enabled })) as {
        categories?: Record<string, boolean>;
      };
      if (res?.categories) setCategories(res.categories);
    } catch {
      setStatusMessage("تعذّر تحديث تفضيلات الإشعارات.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveDevice(id: string) {
    setBusy(true);
    try {
      if (await removePushDevice(id)) {
        setDevices((prev) => prev.filter((d) => d.id !== id));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="mb-5 rounded-2xl border border-border/85 bg-card/95 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_12px_28px_-14px_rgba(0,0,0,0.18)]"
      data-testid="section-push-notifications"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {config?.enabled ? <Bell className="h-4 w-4 text-primary" /> : <BellOff className="h-4 w-4 text-muted-foreground" />}
          <h3 className="text-sm font-semibold">إشعارات المتصفح (Push)</h3>
        </div>
        <span className="text-xs text-muted-foreground" data-testid="push-status-badge">
          {loading
            ? "جارٍ التحميل..."
            : !config?.enabled
              ? "معطّلة"
              : config.status === "configured" && config.clientConfigured
                ? "جاهزة"
                : "بانتظار مفاتيح Firebase"}
        </span>
      </div>

      {foregroundNotice && (
        <div className="mb-3 rounded-lg border border-primary/30 bg-primary/5 p-2.5 text-xs" role="status" data-testid="push-foreground-notice">
          <p className="font-semibold">{foregroundNotice.title}</p>
          <p className="text-muted-foreground">{foregroundNotice.body}</p>
        </div>
      )}

      {statusMessage && (
        <p className="mb-3 text-xs text-muted-foreground" role="status" data-testid="push-status-message">
          {statusMessage}
        </p>
      )}

      <div className="mb-4">
        <button
          type="button"
          disabled={busy || loading || !config?.enabled}
          onClick={() => void handleEnablePush()}
          className="rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground disabled:opacity-50"
          data-testid="button-enable-push"
        >
          تفعيل إشعارات هذا الجهاز
        </button>
      </div>

      <div className="mb-4 space-y-2">
        <p className="text-xs font-medium text-muted-foreground">الفئات</p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {Object.entries(CATEGORY_LABELS).map(([key, label]) => (
            <label key={key} className="flex items-center justify-between rounded-lg border border-border/60 px-3 py-2 text-xs">
              <span>{label}</span>
              <input
                type="checkbox"
                checked={categories[key] ?? true}
                disabled={busy || !config?.enabled}
                onChange={(e) => void handleToggleCategory(key, e.target.checked)}
                data-testid={`toggle-push-${key.toLowerCase()}`}
              />
            </label>
          ))}
        </div>
      </div>

      <div>
        <p className="mb-2 text-xs font-medium text-muted-foreground">الأجهزة المسجّلة ({devices.length}/10)</p>
        {devices.length === 0 ? (
          <p className="text-xs text-muted-foreground" data-testid="push-no-devices">لا توجد أجهزة مسجّلة.</p>
        ) : (
          <ul className="space-y-1.5" data-testid="push-device-list">
            {devices.map((device) => (
              <li key={device.id} className="flex items-center justify-between rounded-lg border border-border/60 px-3 py-1.5 text-xs">
                <span dir="ltr">
                  {device.platform} ••••{device.tokenSuffix}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleRemoveDevice(device.id)}
                  className="text-destructive hover:opacity-80"
                  aria-label={`إزالة الجهاز ${device.tokenSuffix}`}
                  data-testid={`button-remove-push-device-${device.id}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
