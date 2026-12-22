import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "wouter";
import { api } from "@/account/Account";
import { Button } from "@/ui/Button";
import { ErrorState, InlineAlert, Skeleton } from "@/ui/Feedback";
import { Card, PageHeader } from "@/ui/Layout";

/** What the business sees through its link: this one request, never who asked (Connect PR-4). */
type ManualView = {
  purpose: "REQUEST" | "VERIFICATION";
  store: string;
  details: { details?: string; quantity?: number };
  status: string;
  next: string[];
  createdAt: string;
  expiresAt: string;
};

const LABEL: Record<string, string> = {
  SENT: "جديد",
  ACCEPTED: "قبول",
  DECLINED: "اعتذار",
  PREPARING: "قيد التجهيز",
  READY: "جاهز",
  OUT_FOR_DELIVERY: "في الطريق",
  DELIVERED: "تم التسليم",
  CANCELLED: "إلغاء",
};

export default function ConnectManualLinkPage() {
  const { token } = useParams<{ token: string }>();
  const path = `/connect/manual/${encodeURIComponent(token ?? "")}`;
  const [error, setError] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const view = useQuery({ queryKey: ["connect-manual", token], queryFn: async () => (await api(path)) as ManualView, retry: false });

  const move = async (status: string) => {
    setError(null);
    try {
      await api(`${path}/status`, "POST", { status });
      await view.refetch();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذّر تحديث الحالة");
    }
  };
  // Optional, on the person's tap only: the latest position while out for delivery.
  const shareLocation = () => {
    if (!navigator.geolocation) return setError("المتصفح لا يدعم مشاركة الموقع");
    setSharing(true);
    navigator.geolocation.getCurrentPosition(
      async (position) => {
        try {
          await api(`${path}/location`, "POST", { latitude: position.coords.latitude, longitude: position.coords.longitude });
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : "تعذّر إرسال الموقع");
        } finally {
          setSharing(false);
        }
      },
      () => {
        setSharing(false);
        setError("لم يُسمح بالوصول إلى الموقع");
      },
    );
  };

  if (view.isLoading) return <div className="container-app space-y-3 pt-6"><Skeleton className="h-40 w-full rounded-xl" /></div>;
  if (view.isError || !view.data)
    return <div className="container-app pt-6"><ErrorState title="الرابط غير متاح" body="انتهى هذا الرابط أو أُغلق الطلب." /></div>;
  const data = view.data;
  return (
    <div className="container-app space-y-4 pt-6" dir="rtl">
      <PageHeader title={data.purpose === "VERIFICATION" ? "تفعيل الربط اليدوي" : `طلب جديد لدى ${data.store}`} />
      <Card className="space-y-2 p-4">
        <p className="whitespace-pre-wrap">{data.details.details}</p>
        {data.details.quantity ? <p>الكمية: {data.details.quantity}</p> : null}
        <p className="text-sm opacity-70">الحالة: {LABEL[data.status] ?? data.status}</p>
      </Card>
      {error ? <InlineAlert tone="danger">{error}</InlineAlert> : null}
      <div className="flex flex-wrap gap-2">
        {data.next.map((status) => (
          <Button key={status} onClick={() => void move(status)} variant={status === "DECLINED" || status === "CANCELLED" ? "secondary" : "primary"}>
            {LABEL[status] ?? status}
          </Button>
        ))}
        {data.status === "OUT_FOR_DELIVERY" ? (
          <Button variant="secondary" disabled={sharing} onClick={shareLocation}>مشاركة موقعي الآن</Button>
        ) : null}
      </div>
    </div>
  );
}
