import { useEffect, useState } from "react";
import { BellOff, Moon, Settings2, X } from "lucide-react";
import { api } from "../account/Account";
import { forgetPushTokenOnLogout } from "@/push/pushClient";

export type NotificationSettings = {
  dealsEnabled: boolean;
  ordersEnabled: boolean;
  adsEnabled: boolean;
  billingEnabled: boolean;
  adminEnabled: boolean;
  adDailyStatsEnabled: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: number;
  quietHoursEnd: number;
  timezone: string;
  isOwner: boolean;
};

function minutesToTime(mins: number): string {
  const h = Math.floor(mins / 60) % 24;
  const m = mins % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function timeToMinutes(val: string, fallback: number): number {
  const m = /^(\d{2}):(\d{2})$/.exec(val);
  if (!m) return fallback;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallback;
  return h * 60 + min;
}

const CATEGORIES: Array<{ key: keyof Pick<NotificationSettings, "dealsEnabled" | "ordersEnabled" | "adsEnabled" | "billingEnabled" | "adDailyStatsEnabled">; label: string }> = [
  { key: "dealsEnabled", label: "الصفقات والرسائل" },
  { key: "ordersEnabled", label: "الطلبات والتوصيل" },
  { key: "adsEnabled", label: "الإعلانات والترويج" },
  { key: "billingEnabled", label: "الاشتراك والفوترة" },
  { key: "adDailyStatsEnabled", label: "ملخص أداء الإعلانات اليومي" },
];

/**
 * In-chat notification settings card (PR N-3).
 * No separate page: lives inside Jassim's unified chat.
 * Quiet hours are optional and OFF by default (suggested 23:00–08:00 market timezone).
 */
export function ChatNotificationSettingsCard({ onClose }: { onClose: () => void }) {
  const [settings, setSettings] = useState<NotificationSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    void (api("/push/settings", "GET") as Promise<{ settings?: NotificationSettings }>)
      .then((res) => {
        if (active && res?.settings) setSettings(res.settings);
      })
      .catch(() => {
        if (active) setStatus("تعذّر تحميل الإعدادات.");
      });
    return () => {
      active = false;
    };
  }, []);

  async function patch(change: Partial<NotificationSettings>) {
    if (!settings) return;
    setBusy(true);
    setStatus(null);
    const optimistic = { ...settings, ...change };
    setSettings(optimistic);
    try {
      const res = (await api("/push/settings", "PUT", change)) as { settings?: NotificationSettings };
      if (res?.settings) setSettings(res.settings);
      setStatus("تم الحفظ.");
    } catch {
      setSettings(settings);
      setStatus("تعذّر حفظ التغيير.");
    } finally {
      setBusy(false);
    }
  }

  async function handleDisableDevice() {
    setBusy(true);
    try {
      await forgetPushTokenOnLogout();
      setStatus("تم إيقاف الإشعارات على هذا الجهاز.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      dir="rtl"
      role="region"
      aria-label="إعدادات الإشعارات"
      data-testid="chat-notification-settings-card"
      className="rounded-2xl border border-border/80 bg-card/95 p-3 shadow-sm backdrop-blur space-y-3"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Settings2 className="h-4 w-4 text-primary" aria-hidden="true" />
          <p className="text-sm font-semibold text-foreground">إعدادات الإشعارات</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="إغلاق إعدادات الإشعارات"
          className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted"
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      {!settings ? (
        <p className="text-xs text-muted-foreground">جارٍ التحميل…</p>
      ) : (
        <>
          <div className="space-y-1.5">
            {CATEGORIES.map(({ key, label }) => (
              <label key={key} className="flex items-center justify-between gap-2 text-xs text-foreground py-1">
                <span>{label}</span>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={settings[key]}
                  onChange={(e) => void patch({ [key]: e.target.checked })}
                  className="h-4 w-4 accent-primary"
                />
              </label>
            ))}
            {settings.isOwner && (
              <label className="flex items-center justify-between gap-2 text-xs text-foreground py-1 border-t border-border/60 pt-2">
                <span>تنبيهات الإدارة وسقف الإنفاق</span>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={settings.adminEnabled}
                  onChange={(e) => void patch({ adminEnabled: e.target.checked })}
                  className="h-4 w-4 accent-primary"
                />
              </label>
            )}
          </div>

          <div className="border-t border-border/60 pt-2 space-y-2">
            <label className="flex items-center justify-between gap-2 text-xs text-foreground">
              <span className="inline-flex items-center gap-1.5">
                <Moon className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                ساعات الهدوء (اختيارية)
              </span>
              <input
                type="checkbox"
                disabled={busy}
                checked={settings.quietHoursEnabled}
                onChange={(e) => void patch({ quietHoursEnabled: e.target.checked })}
                className="h-4 w-4 accent-primary"
              />
            </label>
            {settings.quietHoursEnabled && (
              <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
                <label className="flex items-center gap-1">
                  من
                  <input
                    type="time"
                    disabled={busy}
                    value={minutesToTime(settings.quietHoursStart)}
                    onChange={(e) => void patch({ quietHoursStart: timeToMinutes(e.target.value, settings.quietHoursStart) })}
                    className="rounded-lg border border-border bg-background px-1.5 py-0.5 text-foreground"
                  />
                </label>
                <label className="flex items-center gap-1">
                  إلى
                  <input
                    type="time"
                    disabled={busy}
                    value={minutesToTime(settings.quietHoursEnd)}
                    onChange={(e) => void patch({ quietHoursEnd: timeToMinutes(e.target.value, settings.quietHoursEnd) })}
                    className="rounded-lg border border-border bg-background px-1.5 py-0.5 text-foreground"
                  />
                </label>
                <span>({settings.timezone})</span>
              </div>
            )}
            <p className="text-[11px] text-muted-foreground">
              عند تشغيلها: تُؤجّل الإشعارات العادية وتصل العاجلة فورًا.
            </p>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handleDisableDevice()}
            data-testid="chat-push-disable-device-btn"
            className="w-full min-h-[40px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-border/80 px-3 text-xs font-medium text-muted-foreground hover:bg-muted disabled:opacity-50"
          >
            <BellOff className="h-3.5 w-3.5" aria-hidden="true" />
            إيقاف كل الإشعارات على هذا الجهاز
          </button>

          {status && <p className="text-[11px] text-muted-foreground">{status}</p>}
        </>
      )}
    </div>
  );
}
