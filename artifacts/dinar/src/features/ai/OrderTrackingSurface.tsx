import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import type { DinarMapMarker } from "../maps/DinarMap";
import {
  getGetOrderTrackingQueryKey,
  useGetOrderTracking,
  type OrderTracking,
} from "@workspace/api-client-react";

type PersistedProgressEvent = {
  type: string;
  occurredAt: string;
  actorRole: string;
};

type OrderTrackingWithProgress = OrderTracking & {
  progress?: unknown;
};

const DinarMap = lazy(() => import("../maps/DinarMap"));
const TRACKABLE_DELIVERY = new Set(["ACCEPTED", "READY_FOR_PICKUP", "PICKED_UP", "OUT_FOR_DELIVERY"]);

function useNow(active: boolean) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 5_000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function ageLabel(observedAt: string, now: number) {
  const seconds = Math.max(0, Math.round((now - Date.parse(observedAt)) / 1000));
  if (seconds < 60) return `قبل ${seconds} ثانية`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `قبل ${minutes} دقيقة`;
  const hours = Math.round(minutes / 60);
  return hours < 48 ? `قبل ${hours} ساعة` : `قبل ${Math.round(hours / 24)} يومًا`;
}

const UNAVAILABLE_COPY: Record<string, string> = {
  NOT_BUYER: "التتبع متاح للمشتري فقط.",
  NOT_COURIER: "هذا الطلب لا يستخدم توصيل المندوب.",
  NOT_ACTIVE: "التسليم ليس في حالة تسمح بالتتبع المباشر الآن.",
  NO_DRIVER: "لم يُسجّل مندوب توصيل معتمد لهذا الطلب بعد.",
  NO_PROVIDER: "لا يتوفر موقع مباشر للمندوب الآن: لم يبدأ مشاركة موقعه أو لا توجد قراءة حديثة. تُعرض حالة الطلب أدناه.",
};

const EVENT_LABELS: Record<string, string> = {
  COURIER_ASSIGNED: "تم إسناد الطلب إلى المندوب",
  PICKED_UP: "استلم المندوب الطلب",
  OUT_FOR_DELIVERY: "بدأ التوصيل",
  ARRIVED: "وصل المندوب",
  HANDED_OFF: "سلّم المندوب الطلب",
  DELIVERED: "تم تسجيل التسليم",
  BUYER_RECEIVED: "أكد المشتري الاستلام",
  DELIVERY_FAILED: "تعذر إتمام التسليم",
  CANCELLED: "أُلغي التوصيل",
};

const ACTOR_LABELS: Record<string, string> = {
  BUYER: "المشتري",
  SELLER: "البائع",
  COURIER: "المندوب",
  SYSTEM: "النظام",
};

function isProgressEvent(value: unknown): value is PersistedProgressEvent {
  if (!value || typeof value !== "object") return false;
  const event = value as Record<string, unknown>;
  return (
    typeof event.type === "string" &&
    typeof event.occurredAt === "string" &&
    typeof event.actorRole === "string"
  );
}

function formatOccurredAt(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat("ar", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function getLiveTrackingMessage(tracking: OrderTracking["tracking"] | undefined) {
  if (!tracking) return "حالة التتبع غير متاحة الآن.";
  if (tracking.state === "UNAVAILABLE") {
    return UNAVAILABLE_COPY[tracking.reason] ?? "التتبع المباشر غير متاح لهذا الطلب.";
  }
  if (tracking.state === "STOPPED") {
    return "توقف التتبع المباشر بعد وصول الطلب إلى حالة نهائية.";
  }
  if (tracking.state === "STALE") {
    return "آخر موقع معروف للمندوب قديم وليس مباشرًا؛ قد يكون الاتصال انقطع. لا يُعرض وقت وصول.";
  }
  return "موقع المندوب مباشر من جهازه. لا يُعرض وقت وصول متوقع لأن خدمة المسارات غير مفعّلة.";
}

export default function OrderTrackingSurface({
  orderId,
}: {
  orderId: string;
}) {
  const tracking = useGetOrderTracking(orderId, {
    query: {
      queryKey: getGetOrderTrackingQueryKey(orderId),
      staleTime: 0,
      gcTime: 0,
      // Poll only while something can still change, and never in a hidden tab (React Query default).
      refetchInterval: (query) => {
        const value = query.state.data;
        if (!value || value.tracking.state === "STOPPED") return false;
        if (value.tracking.state === "LIVE" || value.tracking.state === "STALE") return 10_000;
        return value.delivery && TRACKABLE_DELIVERY.has(value.delivery.status) && value.delivery.method === "COURIER" ? 20_000 : false;
      },
    },
  });

  const data = tracking.data as OrderTrackingWithProgress | undefined;
  const live = data?.tracking.state === "LIVE" || data?.tracking.state === "STALE" ? data.tracking : null;
  const now = useNow(Boolean(live));
  const markers = useMemo<DinarMapMarker[]>(() => {
    const list: DinarMapMarker[] = [];
    if (live)
      list.push({
        id: "driver",
        kind: "driver",
        point: { latitude: live.position.latitude, longitude: live.position.longitude },
        label: live.state === "STALE" ? "آخر موقع معروف للمندوب" : "موقع المندوب الآن",
        stale: live.state === "STALE",
      });
    if (data?.destination) list.push({ id: "destination", kind: "destination", point: data.destination, label: "نقطة التسليم" });
    return list;
  }, [live, data?.destination]);
  const progress = Array.isArray(data?.progress)
    ? data.progress.filter(isProgressEvent)
    : [];

  return (
    <section
      className="mt-3 min-w-0 max-w-[960px] break-words rounded-xl border border-border bg-background p-4"
      aria-label="تتبع الطلب"
      data-testid={`order-tracking-${orderId}`}
      dir="rtl"
      aria-busy={tracking.isLoading || undefined}
    >
      <header className="min-w-0">
        <h3 className="font-semibold text-foreground">متابعة التوصيل</h3>
        {data?.delivery ? (
          <p className="mt-1 text-sm text-muted-foreground" data-testid={`tracking-delivery-status-${orderId}`}>
            {data.delivery.methodLabel} · {data.delivery.statusLabel}
          </p>
        ) : (
          <p className="mt-1 text-sm text-muted-foreground" data-testid={`tracking-delivery-status-${orderId}`}>
            {tracking.isLoading
              ? "جارٍ تحميل تفاصيل التسليم…"
              : tracking.isError
                ? "تفاصيل التسليم غير متاحة الآن."
                : "حالة التسليم غير مسجلة لهذا الطلب."}
          </p>
        )}
      </header>

      {tracking.isLoading ? (
        <div className="mt-4 space-y-3" role="status" aria-label="جارٍ تحميل التتبع" data-testid="tracking-loading">
          <div className="skeleton h-4 w-2/5 rounded" />
          <div className="skeleton h-10 w-full rounded-lg" />
          <span className="sr-only">جارٍ تحميل أحداث الطلب…</span>
        </div>
      ) : tracking.isError ? (
        <div className="mt-3 rounded-lg border border-destructive/25 bg-destructive-soft p-3 text-sm" role="alert" data-testid="tracking-error">
          <p className="text-destructive">تعذر تحميل سجل التتبع الآن. لم تتغير حالة الطلب المحفوظة.</p>
          <button
            type="button"
            className="mt-2 min-h-11 rounded-md border border-border px-3 text-foreground hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            onClick={() => void tracking.refetch()}
            data-testid="button-retry-order-tracking"
          >
            إعادة تحميل التتبع
          </button>
        </div>
      ) : (
        <>
          <p className="mt-3 rounded-lg bg-muted/60 px-3 py-2 text-sm text-muted-foreground" role="status" data-testid={`tracking-live-state-${orderId}`} data-state={data?.tracking.state}>
            {getLiveTrackingMessage(data?.tracking)}
            {live && (
              <>
                {" "}
                <span className="text-foreground" data-testid={`tracking-last-update-${orderId}`}>
                  آخر تحديث للموقع: <time dateTime={live.position.observedAt}>{ageLabel(live.position.observedAt, now)}</time>
                </span>
              </>
            )}
          </p>
          {markers.length > 0 && (
            <div className="mt-3">
              <Suspense fallback={<div className="skeleton h-[220px] w-full rounded-2xl" />}>
                <DinarMap markers={markers} ariaLabel="خريطة متابعة التوصيل" testId={`tracking-map-${orderId}`} />
              </Suspense>
            </div>
          )}

          <div className="mt-4" data-testid={`tracking-progress-${orderId}`}>
            <h4 className="text-sm font-semibold text-foreground">سجل تقدم الطلب</h4>
            {progress.length === 0 ? (
              <p className="mt-2 rounded-lg border border-dashed border-border px-3 py-3 text-sm text-muted-foreground" data-testid={`tracking-progress-empty-${orderId}`}>
                لا توجد أحداث محفوظة لهذا الطلب حتى الآن.
              </p>
            ) : (
              <ol className="mt-3 space-y-0" aria-label="الأحداث المحفوظة للطلب">
                {progress.map((event, index) => (
                  <li
                    key={`${event.type}-${event.occurredAt}-${event.actorRole}-${index}`}
                    className="group relative flex gap-3 pb-4 last:pb-0"
                    data-testid={`tracking-event-${orderId}-${index}`}
                  >
                    <span
                      aria-hidden="true"
                      className="relative mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border-2 border-primary bg-background after:absolute after:top-3 after:h-[calc(100%+1rem)] after:w-px after:bg-border group-last:after:hidden"
                    >
                      <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-foreground">
                        {EVENT_LABELS[event.type] ?? event.type}
                      </p>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        <time dateTime={event.occurredAt}>{formatOccurredAt(event.occurredAt)}</time>
                        <span aria-hidden="true"> · </span>
                        <span>{ACTOR_LABELS[event.actorRole] ?? event.actorRole}</span>
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </>
      )}
    </section>
  );
}
