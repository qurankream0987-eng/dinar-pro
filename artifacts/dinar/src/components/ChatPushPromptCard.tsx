import { useEffect, useState } from "react";
import { Bell, Settings2, X } from "lucide-react";
import { useLocation } from "wouter";
import { useQuery } from "@tanstack/react-query";
import { safeDeepLink } from "@workspace/global";
import { api } from "../account/Account";
import {
  enablePushFromUserAction,
  getPushConfig,
  subscribeForegroundPush,
} from "@/push/pushClient";
import { ChatNotificationSettingsCard } from "./ChatNotificationSettingsCard";
import { ChatUpdatesSummaryCard, type UnreadUpdateItem } from "./ChatUpdatesSummaryCard";

const DISMISS_KEY = "dinar.push.prompt.dismissed";

function isDismissed(userId: string): boolean {
  try {
    return localStorage.getItem(`${DISMISS_KEY}:${userId}`) === "1";
  } catch {
    return false;
  }
}

function setDismissed(userId: string) {
  try {
    localStorage.setItem(`${DISMISS_KEY}:${userId}`, "1");
  } catch {
    /* storage blocked */
  }
}

/**
 * Single gentle push notification card inside Jassim's unified chat.
 * - Shown only when signed in, server push is enabled & client configured,
 *   browser permission is still "default", and the user has not dismissed it.
 * - Also listens for foreground FCM messages and renders a compact RTL banner
 *   that opens the relevant unified chat surface without creating a new page.
 */
export function ChatPushPromptCard({ userId, quiet = false, all = false, onLines }: {
  userId: string;
  /** Something more urgent waits above the conversation: these lines wait behind its «+N». */
  quiet?: boolean;
  /** Everything that waits was asked for. */
  all?: boolean;
  onLines?: (lines: number) => void;
}) {
  const [, setLocation] = useLocation();
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ title: string; body: string; link?: string } | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [updates, setUpdates] = useState<{ count: number; items: UnreadUpdateItem[] }>({ count: 0, items: [] });

  useEffect(() => {
    const onOpenSettings = () => setShowSettings(true);
    window.addEventListener("dinar:open-notification-settings", onOpenSettings);
    return () => window.removeEventListener("dinar:open-notification-settings", onOpenSettings);
  }, []);

  // The line above the conversation already says a new order waits: it is not told twice.
  const waiting = useQuery<{ latest: { id: string } | null }>({ queryKey: ["direct-orders-awaiting"], queryFn: () => api("/direct-orders/awaiting"), enabled: false });
  // Read again when what waits for the seller changes, and when the person comes back to the page, so an order that ended does not keep its line.
  useEffect(() => {
    let active = true;
    const read = () => {
      if (document.visibilityState === "hidden") return;
      void (api("/push/updates?limit=5", "GET") as Promise<{ count?: number; items?: UnreadUpdateItem[] }>)
        .then((res) => {
          if (active && Array.isArray(res?.items)) setUpdates({ count: res.count ?? 0, items: res.items });
        })
        .catch(() => {
          /* ignore when disabled or offline */
        });
    };
    read();
    document.addEventListener("visibilitychange", read);
    return () => {
      active = false;
      document.removeEventListener("visibilitychange", read);
    };
  }, [userId, waiting.data]);
  const shown = waiting.data?.latest ? updates.items.filter((item) => item.event !== "order.created") : updates.items;
  const shownCount = updates.count - (updates.items.length - shown.length);

  useEffect(() => {
    let active = true;
    let unsubscribe = () => {};

    if (typeof window === "undefined" || !("Notification" in window) || !("serviceWorker" in navigator)) {
      return;
    }

    void getPushConfig().then((cfg) => {
      if (!active || !cfg?.enabled || !cfg.clientConfigured) return;

      if (Notification.permission === "default" && !isDismissed(userId)) {
        setVisible(true);
      }

      void subscribeForegroundPush((payload) => {
        if (!active) return;
        setNotice(payload);
      }).then((fn) => {
        if (active) unsubscribe = fn;
        else fn();
      });
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, [userId]);

  async function handleEnable() {
    setBusy(true);
    try {
      const outcome = await enablePushFromUserAction();
      if (outcome === "ENABLED") {
        setVisible(false);
        setNotice({
          title: "جاسم",
          body: "تم تفعيل إشعارات جاسم لهذا الجهاز.",
        });
      } else if (outcome === "DENIED") {
        setDismissed(userId);
        setVisible(false);
      }
    } finally {
      setBusy(false);
    }
  }

  function handleDismiss() {
    setDismissed(userId);
    setVisible(false);
  }

  function openLink(link: string) {
    setLocation(link);
    if (link.startsWith("/ai")) window.dispatchEvent(new Event("dinar:open-surface"));
  }

  function handleOpenNotice() {
    const link = notice?.link;
    setNotice(null);
    if (link) {
      openLink(safeDeepLink(link));
    }
  }

  async function handleOpenUpdate(item: UnreadUpdateItem, safeLink: string) {
    setUpdates((prev) => {
      const nextItems = prev.items.filter((x) => x.id !== item.id);
      return { count: Math.max(0, prev.count - 1), items: nextItems };
    });
    void api("/push/updates/read", "POST", { ids: [item.id] }).catch(() => {});
    openLink(safeLink);
  }

  async function handleDismissAllUpdates() {
    setUpdates({ count: 0, items: [] });
    void api("/push/updates/read", "POST", {}).catch(() => {});
  }

  const lines = (shownCount > 0 ? 1 : 0) + (visible ? 1 : 0);
  useEffect(() => { onLines?.(lines); }, [lines]);
  useEffect(() => () => onLines?.(0), []);
  const showUpdates = !showSettings && shownCount > 0 && !quiet;
  // One line at a time: the offer to turn notifications on comes when there is no news to tell.
  const showPrompt = visible && !quiet && (all || !showUpdates);
  if (!showPrompt && !showUpdates && !notice && !showSettings) return null;

  return (
    <div dir="rtl" className="px-3 pb-2 space-y-2" data-testid="chat-push-container">
      {showSettings && (
        <ChatNotificationSettingsCard onClose={() => setShowSettings(false)} />
      )}

      {showUpdates && (
        <ChatUpdatesSummaryCard
          count={shownCount}
          items={shown}
          onOpen={(item, link) => void handleOpenUpdate(item, link)}
          onDismissAll={() => void handleDismissAllUpdates()}
        />
      )}

      {notice && (
        <div
          role="status"
          aria-live="polite"
          data-testid="chat-push-foreground-banner"
          className="flex items-center justify-between gap-2 rounded-2xl border border-primary/30 bg-card/95 px-3 py-2 text-xs shadow-sm backdrop-blur"
        >
          <button
            type="button"
            onClick={handleOpenNotice}
            className="min-h-[44px] flex-1 text-right"
          >
            <p className="font-semibold text-foreground">{notice.title}</p>
            <p className="text-muted-foreground">{notice.body}</p>
          </button>
          <button
            type="button"
            onClick={() => setShowSettings(true)}
            aria-label="إعدادات الإشعارات"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted"
          >
            <Settings2 className="h-4 w-4" aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={() => setNotice(null)}
            aria-label="إغلاق التنبيه"
            className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {showPrompt && (
        <div
          role="region"
          aria-label="تفعيل الإشعارات"
          data-testid="chat-push-prompt-card"
          className="flex flex-col gap-2 rounded-2xl border border-border/80 bg-card/95 p-3 shadow-sm backdrop-blur sm:flex-row sm:items-center sm:justify-between"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Bell className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold leading-snug text-foreground">
                لا تفوّت ردود الصفقات
              </p>
              <p className="text-xs leading-relaxed text-muted-foreground">
                فعّل إشعارات جاسم ليصلك تنبيه عند وصول رسالة أو طلب جديد.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleEnable()}
              data-testid="chat-push-enable-btn"
              className="min-h-[44px] rounded-xl bg-primary px-3.5 text-xs font-semibold text-primary-foreground disabled:opacity-50"
            >
              تفعيل الإشعارات
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={handleDismiss}
              data-testid="chat-push-dismiss-btn"
              className="min-h-[44px] rounded-xl border border-border/70 px-3 text-xs font-medium text-muted-foreground hover:bg-muted"
            >
              ليس الآن
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
