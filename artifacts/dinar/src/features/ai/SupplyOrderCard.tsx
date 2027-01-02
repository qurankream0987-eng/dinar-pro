/**
 * A shop's list from several suppliers in one card (DINAR_COMBINED_ORDER). Each product is sent as its
 * own direct order to its supplier and paid to them; a line that fails leaves the others as they are.
 * Every price and limit comes from the server, which prices each order again when it is sent.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { getGetOrdersQueryKey } from "@workspace/api-client-react";
import { formatMoney } from "@workspace/global";
import { api } from "@/account/Account";
import { friendlyError } from "@/lib/errors";
import { Button } from "@/ui/Button";
import { Checkbox, Chip, Field, Input } from "@/ui/Field";
import { InlineAlert, Skeleton } from "@/ui/Feedback";
import { QuantitySelector } from "@/ui/Commerce";
import { directOrderHeadline } from "@/features/ai/DirectOrderCard";

type Payment = "CASH_IN_PERSON" | "CLIQ";
type Choice = { listingId: string; title: string; imageUrl: string | null; sellerId: string; sellerName: string; unitPriceMinor: number; tiers: { minQuantity: number; unitPriceMinor: number }[]; min: number; max: number; stockStated: boolean; fulfilment: "PICKUP" | "DELIVERY"; place: string | null; payments: Payment[] };
type Line = { ref: string; name: string; quantity: number } & (
  | { state: "READY"; choices: Choice[] }
  | { state: "NONE"; told?: boolean }
  | { state: "SENT"; order: { id: string; status: string; title: string; sellerName: string; totalMinor: number } }
);
export type SupplyOrder = { kind: "SUPPLY_ORDER"; currency: string; expired: boolean; lines: Line[]; phone: string | null; place: { city: string; area: string; details: string } | null; method: Payment | null };
type Picked = { choice: number; quantity: number; on: boolean; error?: string };

const PAY: Record<Payment, string> = { CASH_IN_PERSON: "نقدًا عند التسليم", CLIQ: "تحويل CliQ" };
export const supplyKey = (planId: string) => ["supply-order", planId];
/** The price of one piece at this quantity, as the order charges it. */
export const unitAt = (choice: Pick<Choice, "unitPriceMinor" | "tiers">, quantity: number) => choice.tiers.reduce((unit, tier) => (tier.minQuantity <= quantity ? Math.min(unit, tier.unitPriceMinor) : unit), choice.unitPriceMinor);

export function SupplyOrderCard({ planId }: { planId: string }) {
  const plan = useQuery<SupplyOrder>({ queryKey: supplyKey(planId), queryFn: () => api(`/supply-orders/${planId}`), staleTime: Infinity, refetchOnMount: "always", retry: false });
  if (plan.isLoading) return <div aria-busy="true" aria-label="جارٍ التحميل"><Skeleton className="h-28 w-full rounded-xl" /></div>;
  if (!plan.data) return <InlineAlert tone="warning">{friendlyError(plan.error)}</InlineAlert>;
  return <Review planId={planId} data={plan.data} />;
}

function Review({ planId, data }: { planId: string; data: SupplyOrder }) {
  const qc = useQueryClient();
  const [picked, setPicked] = useState<Record<string, Picked>>({});
  const [methods, setMethods] = useState<Record<string, Payment>>({});
  const [phone, setPhone] = useState(data.phone ?? "");
  const [city, setCity] = useState(data.place?.city ?? "");
  const [area, setArea] = useState(data.place?.area ?? "");
  const [details, setDetails] = useState(data.place?.details ?? "");
  const [remember, setRemember] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const change = (ref: string, next: Partial<Picked>) => setPicked((now) => ({ ...now, [ref]: { ...(now[ref] ?? { choice: 0, on: true, quantity: data.lines.find((line) => line.ref === ref)!.quantity }), error: undefined, ...next } }));

  const ready = data.lines.flatMap((line) => {
    if (line.state !== "READY") return [];
    const now = picked[line.ref] ?? { choice: 0, on: true, quantity: line.quantity };
    const choice = line.choices[now.choice] ?? line.choices[0]!;
    const unit = unitAt(choice, now.quantity);
    return [{ ...line, ...now, choice, chosen: now.choice, unit, total: unit * now.quantity, fits: now.quantity >= choice.min && now.quantity <= choice.max }];
  });
  const suppliers = [...new Map(ready.map((line) => [line.choice.sellerId, line.choice.sellerName]))].map(([id, name]) => {
    const lines = ready.filter((line) => line.choice.sellerId === id);
    const payments = (["CASH_IN_PERSON", "CLIQ"] as const).filter((way) => lines.every((line) => line.choice.payments.includes(way)));
    const method = methods[id] && payments.includes(methods[id]!) ? methods[id]! : data.method && payments.includes(data.method) ? data.method : payments[0];
    return { id, name, lines, payments, method, total: lines.filter((line) => line.on).reduce((sum, line) => sum + line.total, 0) };
  });
  const sending = ready.filter((line) => line.on);
  const delivers = sending.some((line) => line.choice.fulfilment === "DELIVERY");
  const sent = data.lines.filter((line): line is Extract<Line, { state: "SENT" }> => line.state === "SENT");
  const none = data.lines.filter((line) => line.state === "NONE" && (data.expired || !line.told));

  const submit = async () => {
    const wrong = sending.find((line) => !line.fits);
    if (wrong) return setError(`«${wrong.choice.title}»: ${wrong.quantity < wrong.choice.min ? `أقل كمية ${wrong.choice.min}` : `المتاح ${wrong.choice.max} في الطلب الواحد`}.`);
    if (delivers && (city.trim().length < 2 || area.trim().length < 2 || details.trim().length < 3)) return setError("أكمل عنوان محلك: المدينة والمنطقة والشارع.");
    if (phone.trim().length < 6) return setError("اكتب رقم هاتفك ليتواصل معك الموردون.");
    setBusy(true);
    setError("");
    let saved = false;
    for (const supplier of suppliers)
      for (const line of supplier.lines.filter((item) => item.on)) {
        try {
          await api("/direct-orders", "POST", {
            listingId: line.choice.listingId, ref: line.ref, quantity: line.quantity, method: supplier.method ?? line.choice.payments[0]!, phone: phone.trim(), expectedSubtotalMinor: line.total, another: true,
            ...(remember && !saved ? { remember } : {}),
            ...(line.choice.fulfilment === "DELIVERY" ? { address: { city: city.trim(), area: area.trim(), details: details.trim() } } : {}),
          });
          saved = true;
        } catch (e) {
          change(line.ref, { choice: line.chosen, quantity: line.quantity, on: true, error: friendlyError(e) });
        }
      }
    await qc.invalidateQueries({ queryKey: supplyKey(planId) });
    void qc.invalidateQueries({ queryKey: getGetOrdersQueryKey() });
    setBusy(false);
  };

  return (
    <div className="space-y-4 pt-1 text-foreground" data-testid="supply-order">
      {sent.map((line) => (
        <div key={line.ref} className="rounded-xl border border-border p-3" data-testid="supply-sent">
          <p className="font-semibold">{line.order.title}</p>
          <p className="text-muted-foreground">{line.order.sellerName} · <span className="num">{formatMoney(line.order.totalMinor, data.currency)}</span> · {directOrderHeadline({ role: "BUYER", status: line.order.status, automatic: null, delivery: { method: "PICKUP", when: null, status: null, place: null } }).title}</p>
        </div>
      ))}
      {suppliers.map((supplier) => (
        <section key={supplier.id} className="space-y-3 rounded-xl border border-border p-3" aria-label={supplier.name} data-testid="supply-supplier">
          <div className="flex items-center justify-between gap-3">
            <h4 className="font-semibold">{supplier.name}</h4>
            <span className="num font-bold" data-testid="supply-supplier-total">{formatMoney(supplier.total, data.currency)}</span>
          </div>
          {supplier.lines.map((line) => (
            <div key={line.ref} className="space-y-2 border-t border-border pt-3" data-testid="supply-line">
              <Checkbox checked={line.on} onChange={(on) => change(line.ref, { on })}>{line.choice.title}</Checkbox>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <QuantitySelector label={`كمية ${line.choice.title}`} size="sm" value={line.quantity} max={line.choice.max} disabled={busy || !line.on} onChange={(quantity) => change(line.ref, { quantity })} />
                <span><span className="num">{formatMoney(line.unit, data.currency)}</span> × {line.quantity} = <span className="num font-semibold" data-testid="supply-line-total">{formatMoney(line.total, data.currency)}</span></span>
              </div>
              <p className="text-xs leading-5 text-muted-foreground">
                {line.choice.fulfilment === "DELIVERY" ? "يوصله المورد" : `الاستلام من المورد${line.choice.place ? `: ${line.choice.place}` : ""}`}
                {line.choice.min > 1 && ` · أقل كمية ${line.choice.min}`}
                {line.choice.stockStated ? ` · المتوفر ${line.choice.max}` : " · لم يذكر المخزون"}
              </p>
              {line.choices.length > 1 && (
                <div className="space-y-2" role="group" aria-label={`موردو ${line.name}`}>
                  {line.choices.map((choice, index) => (
                    <button key={choice.listingId} type="button" disabled={busy} aria-pressed={index === line.chosen} onClick={() => change(line.ref, { choice: index })} data-testid="supply-choice" className="block min-h-11 w-full whitespace-normal break-words rounded-lg border border-border px-3 py-2 text-start leading-6 aria-pressed:border-primary aria-pressed:bg-primary-soft/60 aria-pressed:font-semibold">
                      {choice.sellerName}: {choice.title} · <span className="num">{formatMoney(unitAt(choice, line.quantity) * line.quantity, data.currency)}</span>
                    </button>
                  ))}
                </div>
              )}
              {line.error && <InlineAlert tone="danger" testId="supply-line-error">{line.error}</InlineAlert>}
            </div>
          ))}
          {supplier.payments.length > 1 && (
            <div className="flex flex-wrap gap-2" role="group" aria-label={`الدفع إلى ${supplier.name}`}>
              {supplier.payments.map((way) => <Chip key={way} active={way === supplier.method} onClick={() => setMethods((now) => ({ ...now, [supplier.id]: way }))}>{PAY[way]}</Chip>)}
            </div>
          )}
          {supplier.payments.length === 1 && <p className="text-xs text-muted-foreground">الدفع: {PAY[supplier.payments[0]!]}</p>}
          {supplier.payments.length === 0 && <p className="text-xs text-muted-foreground">الدفع لكل منتج: {supplier.lines.map((line) => `${line.choice.title.slice(0, 30)} ${PAY[line.choice.payments[0]!]}`).join("، ")}</p>}
        </section>
      ))}
      {none.length > 0 && <p className="text-muted-foreground" data-testid="supply-none">{data.expired ? "انتهت صلاحية هذه الأسعار؛ اكتب طلبيتك من جديد: " : "لا مورد متاح الآن: "}{none.map((line) => `${line.quantity} ${line.name}`).join("، ")}</p>}
      {ready.length > 0 && (
        <>
          {delivers && (
            <fieldset className="space-y-3">
              <legend className="mb-2 font-semibold">عنوان محلك</legend>
              <div className="grid grid-cols-2 gap-3">
                <Field label="المدينة"><Input value={city} maxLength={100} onChange={(e) => setCity(e.target.value)} data-testid="supply-city" /></Field>
                <Field label="المنطقة"><Input value={area} maxLength={100} onChange={(e) => setArea(e.target.value)} data-testid="supply-area" /></Field>
              </div>
              <Field label="الشارع والبناية"><Input value={details} maxLength={300} onChange={(e) => setDetails(e.target.value)} data-testid="supply-details" /></Field>
            </fieldset>
          )}
          <Field label="رقم هاتفك" hint="يراه كل مورد بعد أن يقبل طلبك فقط."><Input value={phone} type="tel" inputMode="tel" dir="ltr" maxLength={32} onChange={(e) => setPhone(e.target.value)} data-testid="supply-phone" /></Field>
          <Checkbox checked={remember} onChange={setRemember}>احفظ بياناتي للطلبية القادمة</Checkbox>
          <div className="flex items-center justify-between border-t border-border pt-3">
            <span className="text-muted-foreground">مجموع الطلبية</span>
            <span className="num text-lg font-bold" data-testid="supply-total">{formatMoney(sending.reduce((sum, line) => sum + line.total, 0), data.currency)}</span>
          </div>
          {delivers && <p className="text-muted-foreground">أجرة التوصيل، إن وُجدت، ليست ضمن المجموع؛ تتفق عليها مع كل مورد.</p>}
          {error && <InlineAlert tone="danger" testId="supply-error">{error}</InlineAlert>}
          <Button block size="lg" variant="gold" loading={busy} disabled={!sending.length} onClick={() => void submit()} data-testid="supply-submit">
            أرسل الطلبية إلى {new Set(sending.map((line) => line.choice.sellerId)).size === 1 ? "المورد" : "الموردين"}
          </Button>
          <p className="text-xs leading-5 text-muted-foreground">يصل كل منتج إلى مورده طلبًا مستقلًا. لا تدفع الآن؛ تدفع لكل مورد مباشرة بعد قبوله، وجاسم لا يستلم أي مبلغ.</p>
        </>
      )}
    </div>
  );
}
