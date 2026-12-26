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
  details: { details?: string; quantity?: number; pickup?: string; dropoff?: string; time?: string; partySize?: number; type?: "BOOKING" };
  status: string;
  next: string[];
  /** G7: a Jassim driver closes the request only with the requester's handover code. */
  handoverRequired?: boolean;
  codeLength?: number;
  /** A delivery of a direct order: the address and numbers arrive once the company accepts. */
  delivery?: Record<"pickup" | "dropoff", { city: string; area: string; details: string | null; phone: { e164: string; display: string } | null }> & { collect: string | null; payer: "BUYER" | "SELLER" };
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
  const [handoverCode, setHandoverCode] = useState("");
  const view = useQuery({ queryKey: ["connect-manual", token], queryFn: async () => (await api(path)) as ManualView, retry: false });
  // G6: the customer's messages and the business's answers, with no number on either side.
  const thread = useQuery({
    queryKey: ["connect-manual-messages", token],
    queryFn: async () => (await api(`${path}/messages`)) as { messages: { from: "CUSTOMER" | "BUSINESS"; text: string; at: string }[] },
    retry: false,
    refetchInterval: 20_000,
    enabled: view.data?.purpose === "REQUEST",
  });
  const [draft, setDraft] = useState("");
  const send = async () => {
    const text = draft.trim();
    if (!text) return;
    setError(null);
    try {
      await api(`${path}/messages`, "POST", { text });
      setDraft("");
      await thread.refetch();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذّر إرسال الرسالة");
    }
  };

  const move = async (status: string) => {
    setError(null);
    try {
      const needsCode = status === "DELIVERED" && view.data?.handoverRequired;
      const digits = view.data?.codeLength ?? 6;
      if (needsCode && handoverCode.length !== digits) return setError(`اكتب رمز التسليم المكوّن من ${digits} أرقام كما يعطيك إياه صاحب الطلب`);
      await api(`${path}/status`, "POST", needsCode ? { status, handoverCode } : { status });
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
      <PageHeader title={data.purpose === "VERIFICATION" ? "تفعيل الربط اليدوي" : `${data.details.type === "BOOKING" ? "حجز جديد" : "طلب جديد"} لدى ${data.store}`} />
      <Card className="space-y-2 p-4">
        <p className="whitespace-pre-wrap">{data.details.details}</p>
        {data.details.quantity ? <p>الكمية: {data.details.quantity}</p> : null}
        {data.details.pickup ? <p>من: {data.details.pickup}</p> : null}
        {data.details.dropoff ? <p>إلى: {data.details.dropoff}</p> : null}
        {data.details.time ? <p>الوقت: {data.details.time}</p> : null}
        {data.details.partySize ? <p>العدد: {data.details.partySize}</p> : null}
        {data.delivery ? (
          <>
            {(["pickup", "dropoff"] as const).map((side) => data.delivery![side].details || data.delivery![side].phone ? (
              <p key={side}>{side === "pickup" ? "البائع" : "المشتري"}: {data.delivery![side].details} {data.delivery![side].phone ? <a className="underline" dir="ltr" href={`tel:${data.delivery![side].phone!.e164}`}>{data.delivery![side].phone!.display}</a> : null}</p>
            ) : null)}
            {data.delivery.collect ? <p>استلم من المشتري {data.delivery.collect} وسلّمها للبائع.</p> : null}
            <p>أجرة التوصيل يدفعها {data.delivery.payer === "BUYER" ? "المشتري" : "البائع"} لك مباشرة.</p>
          </>
        ) : null}
        <p className="text-sm opacity-70">الحالة: {LABEL[data.status] ?? data.status}</p>
      </Card>
      {data.handoverRequired && data.next.includes("DELIVERED") ? (
        <div className="flex items-center gap-2">
          <label htmlFor="handover-code">رمز التسليم</label>
          <input id="handover-code" inputMode="numeric" autoComplete="one-time-code" maxLength={data.codeLength ?? 6} className="w-28 rounded-md border px-2 py-1" value={handoverCode} onChange={(event) => setHandoverCode(event.target.value.replace(/\D/g, ""))} />
        </div>
      ) : null}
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
      {data.purpose === "REQUEST" ? (
        <Card className="space-y-2 p-4">
          <h2 className="font-semibold">مراسلة صاحب الطلب</h2>
          <p className="text-xs opacity-70">لا يرى أحدكما رقم الآخر؛ تُخفى الأرقام والبريد من الرسائل.</p>
          <ul className="space-y-1" aria-live="polite">
            {(thread.data?.messages ?? []).map((item, index) => (
              <li key={`${item.at}-${index}`} className={item.from === "BUSINESS" ? "text-start" : "text-end opacity-80"}>
                <span className="text-xs opacity-60">{item.from === "BUSINESS" ? "أنت" : "صاحب الطلب"}: </span>
                <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{item.text}</span>
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            <label className="sr-only" htmlFor="relay-text">رسالة إلى صاحب الطلب</label>
            <input id="relay-text" className="min-w-0 flex-1 rounded-md border px-2 py-1" maxLength={500} value={draft} onChange={(event) => setDraft(event.target.value)} />
            <Button onClick={() => void send()} disabled={!draft.trim()}>إرسال</Button>
          </div>
        </Card>
      ) : null}
    </div>
  );
}
