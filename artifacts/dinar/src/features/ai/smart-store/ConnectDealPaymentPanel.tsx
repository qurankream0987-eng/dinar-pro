/**
 * Cash on delivery or the business's own CliQ for an order a Jassim Connect business accepted in its
 * own system. The card is built by the server for one party and re-read after every action; the buyer
 * pays the business directly. «دفعت» is the buyer's claim only, and only the business confirms
 * receipt or cash collected. Jassim never receives or holds the money.
 */
import { useCallback, useEffect, useState } from "react";

type Method = { code: string; label: string; kind: "DIRECT" | "COD"; available: boolean; reason?: string };
export type ConnectDealCard = {
  kind: "CONNECT_DEAL_PAYMENT";
  confirmationId: string;
  viewerRole: "BUYER" | "SELLER";
  businessName: string;
  status: string;
  statusLabel: string;
  version: number;
  currency: string;
  storeAmount: { amount: string; source: "STORE" } | null;
  acceptedMethods: Method[];
  proposal: { code: string; label: string; by: "BUYER" | "SELLER"; awaiting: "BUYER" | "SELLER" } | null;
  agreedMethod: { code: string; label: string; kind: "DIRECT" | "COD" } | null;
  instructionsAvailable: boolean;
  instructionFields: string[];
  payment: { verification: "NONE" | "UNVERIFIED_BUYER_CLAIM" | "SELLER_ATTESTED"; platformVerified: false };
  actions: string[];
  notice: string;
};

export function isConnectDealCard(value: unknown): value is ConnectDealCard {
  const card = value as Partial<ConnectDealCard> | undefined;
  return Boolean(card && card.kind === "CONNECT_DEAL_PAYMENT" && typeof card.confirmationId === "string" && Array.isArray(card.actions));
}

const FIELD_LABELS: Record<string, string> = {
  beneficiaryName: "اسم المستفيد",
  alias: "الاسم المستعار في CliQ (Alias)",
  phone: "رقم الهاتف المربوط بـ CliQ",
  bankName: "البنك",
  note: "ملاحظة",
};

const button = "min-h-11 rounded-lg border px-3 py-2 text-sm font-medium transition hover:bg-muted disabled:opacity-50";

async function call(path: string, init?: RequestInit) {
  const response = await fetch(path, { credentials: "include", cache: "no-store", ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw Object.assign(new Error(data?.error ?? "تعذر إكمال الطلب الآن."), { status: response.status });
  return data;
}

export function ConnectDealPaymentPanel({ confirmationId, initial, active = true }: { confirmationId: string; initial?: ConnectDealCard; active?: boolean }) {
  const base = `/api/connect/action-confirmations/${encodeURIComponent(confirmationId)}/deal-payment`;
  const [card, setCard] = useState<ConnectDealCard | null>(initial ?? null);
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [details, setDetails] = useState<{ instructions: Record<string, string>; notice: string } | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});

  const load = useCallback(() => {
    call(base).then((next) => (isConnectDealCard(next) ? setCard(next) : setHidden(true)), () => setHidden(true));
  }, [base]);
  useEffect(() => {
    if (!initial) load();
  }, [initial, load]);
  if (hidden || !card) return null;

  const can = (action: string) => active && !busy && card.actions.includes(action);
  const act = async (action: Record<string, unknown>) => {
    setBusy(true);
    setMessage("");
    try {
      const result = await call(base, { method: "POST", body: JSON.stringify({ action, expectedVersion: card.version }) });
      setMessage(String(result.message ?? ""));
      if (isConnectDealCard(result.card)) setCard(result.card);
    } catch (error) {
      setMessage((error as Error).message);
      load();
    } finally {
      setBusy(false);
    }
  };
  const seller = card.viewerRole === "SELLER";
  return (
    <section dir="rtl" aria-label="الدفع لهذا الطلب" className="space-y-3 rounded-lg border p-3 text-sm" data-testid="connect-deal-payment" data-status={card.status} data-viewer-role={card.viewerRole}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-semibold">{seller ? "الدفع لطلب وصل إلى نظامك" : `الدفع مباشرة لـ ${card.businessName}`}</p>
        <span role="status" className="rounded-full border px-2 py-0.5 text-[11px]" data-testid="connect-deal-status">{card.statusLabel}</span>
      </header>
      {card.storeAmount && (
        <p className="text-xs"><span className="text-muted-foreground">المبلغ كما أرسله المتجر: </span><bdi dir="ltr" className="font-semibold tabular-nums">{card.storeAmount.amount} {card.currency}</bdi></p>
      )}

      {!card.agreedMethod && !card.proposal && (
        card.acceptedMethods.length ? (
          <ul className="flex flex-wrap gap-2" data-testid="connect-deal-methods">
            {card.acceptedMethods.map((method) => (
              <li key={method.code}>
                <button type="button" className={button} disabled={seller || !can("CHOOSE") || !method.available} title={method.available ? undefined : method.reason} data-method={method.code}
                  onClick={() => act({ type: "CHOOSE", method: method.code })}>
                  {method.label}
                  <span className="block text-xs font-normal text-muted-foreground">{method.kind === "COD" ? (method.available ? "تدفع للمندوب عند الاستلام" : "غير متاح لهذا الطلب") : "تحويل مباشر إلى النشاط"}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">{seller ? "لم تحدد بعد الدفع عند الاستلام أو CliQ في طرق الدفع لديك." : "لم يحدد النشاط الدفع عند الاستلام أو CliQ بعد؛ ادفع وفق ما يرسله المتجر."}</p>
        )
      )}

      {card.proposal && (
        <div className="rounded-lg border border-amber-500/40 p-2 text-xs">
          <p>{card.proposal.by === "BUYER" ? "المشتري" : "النشاط"} يقترح: <strong>{card.proposal.label}</strong>، بانتظار موافقة {card.proposal.awaiting === "SELLER" ? "النشاط" : "المشتري"}.</p>
          {can("ACCEPT_PROPOSAL") && (
            <div className="mt-2 flex gap-2">
              <button type="button" className={button} onClick={() => act({ type: "RESPOND", accept: true })}>موافق</button>
              <button type="button" className={button} onClick={() => act({ type: "RESPOND", accept: false })}>أرفض</button>
            </div>
          )}
        </div>
      )}

      {card.agreedMethod && (
        <div className="rounded-lg bg-muted/50 p-2 text-xs" data-testid="connect-deal-agreed">
          <p>الطريقة المتفق عليها: <strong>{card.agreedMethod.label}</strong></p>
          {card.agreedMethod.kind === "COD" && <p className="mt-1 text-muted-foreground">تدفع عند الاستلام مباشرة للنشاط أو مندوبه.</p>}
          {card.instructionsAvailable && !seller && (
            details ? (
              <div className="mt-2 space-y-1" data-testid="connect-deal-instructions">
                {Object.entries(details.instructions).map(([key, value]) => (
                  <p key={key}><span className="text-muted-foreground">{FIELD_LABELS[key] ?? key}: </span><bdi dir="ltr" className="font-mono">{value}</bdi></p>
                ))}
                <p className="text-[11px] text-muted-foreground">{details.notice}</p>
              </div>
            ) : (
              <button type="button" className={`${button} mt-2`} onClick={() => call(`${base}/instructions`).then(setDetails, (e: Error) => setMessage(e.message))}>اعرض بيانات CliQ</button>
            )
          )}
          {!card.instructionsAvailable && !seller && card.agreedMethod.kind === "DIRECT" && <p className="mt-1 text-muted-foreground">ستظهر بيانات CliQ هنا بعد أن يشاركها النشاط.</p>}
          {seller && can("PROVIDE_INSTRUCTIONS") && !card.instructionsAvailable && card.instructionFields.length > 0 && (
            <form className="mt-2 space-y-2" data-testid="connect-deal-instructions-form" onSubmit={(event) => {
              event.preventDefault();
              void act({ type: "PROVIDE_INSTRUCTIONS", instructions: Object.fromEntries(Object.entries(form).filter(([, value]) => value.trim())) });
            }}>
              {card.instructionFields.map((field) => (
                <label key={field} className="block">
                  <span className="text-muted-foreground">{FIELD_LABELS[field] ?? field}</span>
                  <input dir="ltr" className="mt-1 block min-h-11 w-full rounded-lg border bg-background px-2" value={form[field] ?? ""} maxLength={120} onChange={(event) => setForm({ ...form, [field]: event.target.value })} />
                </label>
              ))}
              <button type="submit" className={button} disabled={busy}>شارك بيانات CliQ مع هذا المشتري</button>
            </form>
          )}
          {seller && can("SHARE_INSTRUCTIONS") && <button type="button" className={`${button} mt-2`} onClick={() => act({ type: "SHARE_INSTRUCTIONS" })}>شارك بيانات CliQ المحفوظة</button>}
        </div>
      )}

      {card.payment.verification !== "NONE" && (
        <p className="text-xs text-muted-foreground">{card.payment.verification === "UNVERIFIED_BUYER_CLAIM" ? "المشتري أبلغ أنه دفع؛ هذا إبلاغ وليس تأكيدًا." : "النشاط أكد الاستلام؛ لم يتحقق جاسم من أي تحويل."}</p>
      )}

      {active && (
        <div className="flex flex-wrap gap-2">
          {can("REPORT_PAID") && <button type="button" className={button} onClick={() => act({ type: "REPORT_PAID" })}>أبلغ أنني دفعت</button>}
          {can("CONFIRM_RECEIPT") && <button type="button" className={button} onClick={() => act({ type: "CONFIRM_RECEIPT" })}>استلمت المبلغ</button>}
          {can("REPORT_NOT_RECEIVED") && <button type="button" className={button} onClick={() => act({ type: "REPORT_NOT_RECEIVED" })}>لم يصلني المبلغ</button>}
          {can("COD_COLLECTED") && <button type="button" className={button} onClick={() => act({ type: "COD_COLLECTED" })}>حصّلت المبلغ نقدًا</button>}
          {can("CANCEL") && <button type="button" className={`${button} text-red-600`} onClick={() => act({ type: "CANCEL" })}>إلغاء اتفاق الدفع</button>}
        </div>
      )}
      {message && <p role="status" className="text-xs">{message}</p>}
      <p className="border-t pt-2 text-[11px] leading-5 text-muted-foreground">{card.notice}</p>
    </section>
  );
}
