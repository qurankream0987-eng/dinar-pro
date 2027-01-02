/**
 * The direct order in one card (owner decision 2026-12-26): the buyer confirms the quantity, place,
 * phone and payment; the seller accepts or declines; then both follow the same card until the
 * handover. The parties pay each other: cash on handover or the seller's own CliQ. Jassim never
 * receives the money, and this card never says it does. Prices, stock, permissions and every state
 * come from the server (/api/direct-orders); the handover itself is DealClosurePanel.
 */
import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, HandCoins, Minus, Phone, Plus, ShoppingBag, X } from "lucide-react";
import { toast } from "sonner";
import { getGetOrderQueryKey, getGetOrdersQueryKey } from "@workspace/api-client-react";
import { api } from "@/account/Account";
import { friendlyError } from "@/lib/errors";
import { formatMoney } from "@workspace/global";
import { money } from "@/lib/format";
import { Button } from "@/ui/Button";
import { Checkbox, Chip, ChoiceCard, Field, Input } from "@/ui/Field";
import { ErrorState, InlineAlert, Skeleton } from "@/ui/Feedback";
import { QuantitySelector } from "@/ui/Commerce";
import { SmartImage } from "@/ui/Media";
import { CarrierSection, type Carrier } from "@/features/ai/OrderCarrier";
import { Sheet } from "@/ui/Sheet";
import { DealClosurePanel } from "@/features/DealClosurePanel";

type Payment = "CASH_IN_PERSON" | "CLIQ";
type Fulfilment = "PICKUP" | "DELIVERY" | "SERVICE" | "DIGITAL";
type OptionGroup = { id: string; label: string; selection: "SINGLE" | "MULTI"; min: number; max: number; values: { id: string; label: string; deltaMinor: number; available: boolean }[] };
type FormData = {
  kind: "FORM";
  /** One review: what the account knows is a line to check, and only what is missing is a field. */
  quick?: boolean;
  quantity?: number;
  listing: { id: string; title: string; imageUrl: string | null; sellerName: string; unitPriceMinor: number; agreedPrice: boolean; minQuantity: number; tiers?: { minQuantity: number; unitPriceMinor: number }[]; scale: number; currency: string; available: number | null; fulfilment: Fulfilment; pickupPlace: string | null; deliveryNote?: string | null; options: OptionGroup[] };
  payments: { code: Payment; label: string }[];
  phone: string | null;
  place: { city: string; area: string; details: string } | null;
  method: Payment | null;
  saved: boolean;
};
type Phone = { e164: string; display: string };
export type DirectOrder = {
  kind: "DIRECT_ORDER";
  orderId: string;
  reference: string;
  role: "BUYER" | "SELLER";
  status: string;
  title: string;
  imageUrl: string | null;
  options: string[];
  quantity: number;
  total: string;
  currency: string;
  otherName: string;
  automatic: "SETTING" | "AGREED" | null;
  autoAccept: boolean | null;
  answerBy: string | null;
  closedReason: string | null;
  reorder?: { listingId: string; price: string } | null;
  payment: { method: Payment; label: string; state: string | null; cliqReady: boolean; storedCliq: string | null };
  delivery: { method: Fulfilment; when: string | null; status: string | null; place: { city: string; area: string; details: string | null } | null };
  phones: Phone[];
  carrier: Carrier | null;
};

const orderKey = (id: string) => [...getGetOrderQueryKey(id), "direct"];
const Frame = ({ children, testId }: { children: ReactNode; testId: string }) => (
  <section dir="rtl" className="space-y-4 p-4 text-start" data-testid={testId}>{children}</section>
);
const Loading = () => <div className="space-y-3 p-4" aria-busy="true" aria-label="جارٍ التحميل"><Skeleton className="h-6 w-1/2" /><Skeleton className="h-28 w-full rounded-xl" /></div>;

function ProductLine({ title, imageUrl, detail }: { title: string; imageUrl: string | null; detail: ReactNode }) {
  return (
    <div className="flex items-center gap-3">
      <div className="h-16 w-16 shrink-0 overflow-hidden rounded-lg"><SmartImage src={imageUrl ?? undefined} alt="" eager fallbackIcon={ShoppingBag} /></div>
      <div className="min-w-0 flex-1">
        <h3 className="line-clamp-2 text-md font-semibold">{title}</h3>
        <p className="mt-0.5 text-sm text-muted-foreground">{detail}</p>
      </div>
    </div>
  );
}

/** «شراء»: one form, one confirmation. `cardRef` ties the card to at most one order. */
export function DirectOrderForm({ listingId, cardRef }: { listingId: string; cardRef: string }) {
  const qc = useQueryClient();
  const [another, setAnother] = useState(false);
  const key = ["direct-order-form", listingId, cardRef];
  const form = useQuery<FormData | { kind: "ORDER"; orderId: string; another?: boolean } | { kind: "UNAVAILABLE"; message: string }>({
    queryKey: another ? [...key, "another"] : key,
    queryFn: () => api(`/direct-orders/form?listingId=${encodeURIComponent(listingId)}&ref=${encodeURIComponent(cardRef)}${another ? "&another=1" : ""}`),
    staleTime: Infinity,
    // A card left and opened again asks the server: its order may have been sent meanwhile.
    refetchOnMount: "always",
    retry: false,
  });
  if (form.data?.kind === "ORDER")
    return (
      <>
        <DirectOrderCard orderId={form.data.orderId} />
        {form.data.another && <div className="px-4 pb-4"><Button block variant="ghost" onClick={() => setAnother(true)} data-testid="direct-order-another">أريد طلبًا آخر من هذا المنتج</Button></div>}
      </>
    );
  if (form.isLoading) return <Loading />;
  if (form.isError || form.data?.kind !== "FORM")
    return <Frame testId="direct-order-unavailable"><InlineAlert tone="warning">{form.data?.kind === "UNAVAILABLE" ? form.data.message : friendlyError(form.error)}</InlineAlert></Frame>;
  // Kept with the card and not in it, so a card opened again shows the order it sent.
  return <OrderForm data={form.data} cardRef={cardRef} another={another} onPlaced={(orderId) => { qc.setQueryData(key, { kind: "ORDER", orderId }); setAnother(false); }} />;
}

function OrderForm({ data, cardRef, another, onPlaced }: { data: FormData; cardRef: string; another: boolean; onPlaced: (id: string) => void }) {
  const { listing } = data;
  const qc = useQueryClient();
  const [quantity, setQuantity] = useState(data.quantity ?? listing.minQuantity);
  const [picked, setPicked] = useState<string[]>([]);
  const [method, setMethod] = useState<Payment>(data.method ?? data.payments[0]!.code);
  const [phone, setPhone] = useState(data.phone ?? "");
  const [city, setCity] = useState(data.place?.city ?? "");
  const [area, setArea] = useState(data.place?.area ?? "");
  const [details, setDetails] = useState(data.place?.details ?? "");
  const [when, setWhen] = useState("");
  const [remember, setRemember] = useState(data.saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const service = listing.fulfilment === "SERVICE";
  const delivery = listing.fulfilment === "DELIVERY" || service;
  // Everything was saved from an earlier order: one line to check instead of a form to fill.
  // With `quick` the account's own number and place are enough for that, and only the street is asked.
  const streetOnly = Boolean(data.quick && delivery && data.place?.city && data.place.area && !data.place.details);
  const [editing, setEditing] = useState(data.quick ? !(data.phone && (!delivery || (data.place?.city && data.place.area))) : !(data.saved && data.phone && data.method && (!delivery || (data.place?.city && data.place.area && data.place.details))));
  const max = listing.available ?? 1000;
  const extra = listing.options.flatMap((group) => group.values).reduce((sum, value) => sum + (picked.includes(value.id) ? value.deltaMinor : 0), 0);
  // The seller's own quantity prices; the server prices the order the same way and decides.
  const tiers = listing.tiers ?? [];
  const unit = tiers.reduce((price, tier) => (tier.minQuantity <= quantity ? Math.min(price, tier.unitPriceMinor) : price), listing.unitPriceMinor);
  const total = (unit + extra) * quantity;
  const typed = tiers.length > 0 || listing.minQuantity > 1;
  const missing = listing.options.find((group) => group.values.filter((value) => picked.includes(value.id)).length < group.min);
  const toggle = (group: OptionGroup, id: string) =>
    setPicked((now) => {
      if (now.includes(id)) return now.filter((value) => value !== id);
      const others = group.selection === "SINGLE" ? now.filter((value) => !group.values.some((item) => item.id === value)) : now;
      return others.filter((value) => group.values.some((item) => item.id === value)).length >= group.max ? now : [...others, id];
    });
  const submit = async () => {
    if (quantity < listing.minQuantity || quantity > max) return setError(quantity > max ? `المتاح ${max} فقط.` : `أقل كمية يبيعها البائع ${listing.minQuantity}.`);
    if (missing) return setError(`اختر من «${missing.label}» أولًا.`);
    if (delivery && (city.trim().length < 2 || area.trim().length < 2 || details.trim().length < 3)) {
      if (streetOnly && !editing) return setError("اكتب الشارع والبناية.");
      setEditing(true);
      return setError("أكمل العنوان: المدينة والمنطقة والشارع.");
    }
    if (phone.trim().length < 6) return setError("اكتب رقم هاتفك ليتواصل معك البائع.");
    setBusy(true);
    setError("");
    try {
      const order: DirectOrder = await api("/direct-orders", "POST", {
        listingId: listing.id,
        ref: cardRef,
        quantity,
        method,
        phone: phone.trim(),
        ...(remember || data.saved ? { remember } : {}),
        ...(when.trim() ? { when: when.trim() } : {}),
        expectedSubtotalMinor: total,
        ...(another ? { another } : {}),
        ...(picked.length ? { selection: picked } : {}),
        ...(delivery ? { address: { city: city.trim(), area: area.trim(), details: details.trim() } } : {}),
      });
      qc.setQueryData(orderKey(order.orderId), order);
      void qc.invalidateQueries({ queryKey: getGetOrdersQueryKey() });
      onPlaced(order.orderId);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Frame testId="direct-order-form">
      <ProductLine title={listing.title} imageUrl={listing.imageUrl} detail={<>البائع: {listing.sellerName}{listing.agreedPrice && <><br />بالسعر المتفق عليه بينكما</>}</>} />
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm font-semibold">الكمية</span>
        {typed ? (
          <QuantitySelector label="الكمية" value={quantity} max={max} onChange={setQuantity} ids={{ input: "direct-order-quantity", inc: "direct-order-more" }} />
        ) : (
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" aria-label="إنقاص الكمية" disabled={quantity <= listing.minQuantity} onClick={() => setQuantity(quantity - 1)}><Minus size={16} aria-hidden /></Button>
          <span className="num w-8 text-center font-bold" data-testid="direct-order-quantity">{quantity}</span>
          <Button variant="secondary" size="sm" aria-label="زيادة الكمية" disabled={quantity >= max} onClick={() => setQuantity(quantity + 1)} data-testid="direct-order-more"><Plus size={16} aria-hidden /></Button>
        </div>
        )}
      </div>
      {typed && (
        <div className="space-y-2 text-sm" data-testid="direct-order-tiers">
          {listing.minQuantity > 1 && <p className="text-muted-foreground">أقل كمية للطلب: {listing.minQuantity}</p>}
          {tiers.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {tiers.filter((tier) => tier.minQuantity <= max).map((tier) => (
                <button key={tier.minQuantity} type="button" aria-pressed={unit === tier.unitPriceMinor} onClick={() => setQuantity(tier.minQuantity)} className="min-h-11 rounded-full border border-border px-4 aria-pressed:border-primary aria-pressed:bg-primary-soft/60 aria-pressed:font-semibold">
                  {tier.minQuantity}+ قطعة: <span dir="ltr">{formatMoney(tier.unitPriceMinor, listing.currency)}</span>
                </button>
              ))}
            </div>
          )}
          <p>سعر القطعة لهذه الكمية: <span className="num font-bold" data-testid="direct-order-unit">{formatMoney(unit + extra, listing.currency)}</span></p>
        </div>
      )}
      {listing.options.map((group) => (
        <div key={group.id}>
          <p className="mb-2 text-sm font-semibold">{group.label}{group.min > 0 ? "" : " (اختياري)"}</p>
          <div className="flex flex-wrap gap-2">
            {group.values.map((value) => (
              <button
                key={value.id}
                type="button"
                aria-pressed={picked.includes(value.id)}
                disabled={!value.available}
                onClick={() => toggle(group, value.id)}
                className="min-h-11 rounded-full border border-border px-4 text-sm disabled:opacity-50 aria-pressed:border-primary aria-pressed:bg-primary-soft/60 aria-pressed:font-semibold"
              >
                {value.label}{value.deltaMinor > 0 && <span className="ms-1" dir="ltr">(+{formatMoney(value.deltaMinor, listing.currency)})</span>}
              </button>
            ))}
          </div>
        </div>
      ))}
      {service && <Field label="الوقت المناسب لك (اختياري)"><Input value={when} maxLength={120} placeholder="مثل: السبت بعد العصر" onChange={(e) => setWhen(e.target.value)} data-testid="direct-order-when" /></Field>}
      {editing ? (<>
      {delivery ? (
        <fieldset className="space-y-3">
          <legend className="mb-2 text-sm font-semibold">{service ? "عنوان تقديم الخدمة" : "عنوان التوصيل (يوصله البائع)"}</legend>
          <div className="grid grid-cols-2 gap-3">
            <Field label="المدينة"><Input value={city} maxLength={100} autoComplete="address-level2" onChange={(e) => setCity(e.target.value)} data-testid="direct-order-city" /></Field>
            <Field label="المنطقة"><Input value={area} maxLength={100} autoComplete="address-level3" onChange={(e) => setArea(e.target.value)} data-testid="direct-order-area" /></Field>
          </div>
          <Field label="الشارع والبناية"><Input value={details} maxLength={300} autoComplete="street-address" onChange={(e) => setDetails(e.target.value)} data-testid="direct-order-details" /></Field>
        </fieldset>
      ) : (
        <p className="text-sm"><span className="font-semibold">{listing.fulfilment === "DIGITAL" ? "تسليم رقمي يرسله البائع" : "الاستلام من البائع"}</span>{listing.fulfilment === "PICKUP" && listing.pickupPlace ? `: ${listing.pickupPlace}` : ""}</p>
      )}
      <Field label="رقم هاتفك" hint="يراه البائع بعد أن يقبل الطلب فقط.">
        <Input value={phone} type="tel" inputMode="tel" dir="ltr" maxLength={32} autoComplete="tel" onChange={(e) => setPhone(e.target.value)} data-testid="direct-order-phone" />
      </Field>
      <fieldset className="space-y-2">
        <legend className="mb-2 text-sm font-semibold">الدفع للبائع مباشرة</legend>
        {data.payments.map((payment) => (
          <ChoiceCard key={payment.code} name={`payment-${cardRef}`} value={payment.code} selected={method === payment.code} onSelect={() => setMethod(payment.code)} title={payment.label} testId={`direct-order-pay-${payment.code}`} />
        ))}
      </fieldset>
      <Checkbox checked={remember} onChange={setRemember} testId="direct-order-remember">احفظ بياناتي لأطلب بضغطة واحدة في المرة القادمة</Checkbox>
      </>) : (<>
        <div className="flex items-start justify-between gap-3 rounded-xl border border-border p-3 text-sm" data-testid="direct-order-saved">
          <p className="min-w-0 leading-6">
            {delivery ? <>{[city, area, ...(streetOnly ? [] : [details])].join("، ")}<br /></> : listing.fulfilment === "PICKUP" ? <>الاستلام من البائع{listing.pickupPlace ? `: ${listing.pickupPlace}` : ""}<br /></> : null}
            <span dir="ltr">{phone}</span><br />
            {data.payments.find((payment) => payment.code === method)?.label}
          </p>
          <Button variant="ghost" size="sm" onClick={() => setEditing(true)} data-testid="direct-order-edit">تغيير</Button>
        </div>
        {streetOnly && <Field label="الشارع والبناية"><Input value={details} maxLength={300} autoComplete="street-address" onChange={(e) => setDetails(e.target.value)} data-testid="direct-order-details" /></Field>}
        {data.quick && !data.saved && <Checkbox checked={remember} onChange={setRemember} testId="direct-order-remember">احفظ بياناتي لأطلب بضغطة واحدة في المرة القادمة</Checkbox>}
      </>)}
      <div className="flex items-center justify-between border-t border-border pt-3">
        <span className="text-sm text-muted-foreground">المجموع</span>
        <span className="num text-lg font-bold" data-testid="direct-order-total">{formatMoney(total, listing.currency)}</span>
      </div>
      {listing.fulfilment === "DELIVERY" && (
        <p className="text-sm text-muted-foreground" data-testid="direct-order-delivery-note">
          {listing.deliveryNote && <>التوصيل كما كتبه البائع: {listing.deliveryNote}. </>}أجرة التوصيل، إن وُجدت، ليست ضمن المجموع؛ تتفق عليها مع البائع.
        </p>
      )}
      {error && <InlineAlert tone="danger" testId="direct-order-error">{error}</InlineAlert>}
      <Button block size="lg" variant="gold" loading={busy} onClick={() => void submit()} data-testid="direct-order-submit">أرسل الطلب إلى البائع</Button>
      <p className="text-xs leading-5 text-muted-foreground">لا تدفع الآن. تدفع للبائع مباشرة بعد قبول الطلب. جاسم لا يستلم المبلغ. يصل عنوانك ورقمك إلى البائع ومن يوصل الطلب فقط.</p>
    </Frame>
  );
}

const PLACE_LABEL: Record<Fulfilment, string> = { DELIVERY: "التوصيل إلى: ", SERVICE: "تُقدَّم الخدمة في: ", PICKUP: "الاستلام من البائع: ", DIGITAL: "التسليم رقميًا: " };
const DECLINE = { SELLER: ["المنتج لم يعد متوفرًا", "لا أستطيع الوصول إلى هذه المنطقة", "سبب آخر لدى البائع"], BUYER: ["غيّرت رأيي", "طلبت بالخطأ", "سبب آخر لدى المشتري"] };

/** What this reader should know now, in one sentence. */
export function directOrderHeadline(order: Pick<DirectOrder, "role" | "status" | "delivery" | "automatic"> & { carrier?: Carrier | null }): { title: string; tone: "info" | "success" | "warning" | "danger" } {
  const buyer = order.role === "BUYER";
  if (order.status === "CREATED") return buyer ? { title: "بانتظار قبول البائع", tone: "info" } : { title: "طلب جديد ينتظر قبولك", tone: "warning" };
  if (order.status === "COMPLETED") return { title: "اكتمل الطلب", tone: "success" };
  if (order.status === "CANCELLED") return { title: "أُلغي الطلب", tone: "danger" };
  if (order.status === "DISPUTED") return { title: "الطلب قيد المراجعة", tone: "warning" };
  if (order.status === "SELLER_MARKED_DELIVERED" && order.carrier?.current?.status === "DELIVERED") return buyer ? { title: "وصلك الطلب، بانتظار تأكيد البائع", tone: "success" } : { title: "سُلّم الطلب. أكّد عندما يصلك ثمنه", tone: "warning" };
  if (order.delivery.status === "OUT_FOR_DELIVERY" || order.carrier?.current?.status === "ON_THE_WAY") return { title: buyer ? "الطلب في الطريق إليك" : "الطلب في الطريق إلى المشتري", tone: "info" };
  if (order.delivery.status === "READY_FOR_PICKUP") return { title: buyer ? "الطلب جاهز للاستلام" : "الطلب جاهز وينتظر المشتري", tone: "info" };
  if (order.automatic && !buyer) return { title: order.automatic === "AGREED" ? "طلب مؤكد بالسعر المتفق عليه، جهّزه" : "طلب جديد قُبل تلقائيًا، جهّزه", tone: "success" };
  return { title: buyer ? "قُبل طلبك" : "قبلت الطلب، جهّزه للمشتري", tone: "success" };
}

/** What to say about the money: always what a party reported, never that Jassim verified it. */
export function directPaymentLine(order: Pick<DirectOrder, "role" | "payment">): string {
  const { state } = order.payment;
  if (state === "SELLER_CONFIRMED_RECEIPT" || state === "COMPLETED") return "أكد البائع أنه استلم المبلغ.";
  if (state === "BUYER_REPORTED_PAID") return order.role === "BUYER" ? "أبلغت أنك دفعت؛ ينتظر تأكيد البائع." : "أبلغ المشتري أنه دفع. تحقق من حسابك ثم أكّد.";
  if (state === "DISPUTED") return "قال البائع إن المبلغ لم يصله بعد.";
  if (state === "AWAITING_PAYMENT" && order.payment.method === "CLIQ") return "تحويل CliQ إلى البائع، ولم يُبلَّغ عنه بعد.";
  return order.payment.method === "CLIQ" ? "الدفع عبر CliQ بعد قبول الطلب." : "الدفع نقدًا عند التسليم.";
}

export function DirectOrderCard({ orderId }: { orderId: string }) {
  const qc = useQueryClient();
  const query = useQuery<DirectOrder>({ queryKey: orderKey(orderId), queryFn: () => api(`/direct-orders/${encodeURIComponent(orderId)}`), refetchInterval: 20_000, retry: 1 });
  const [cliq, setCliq] = useState<string>();
  const [shown, setShown] = useState<string>();
  const [declining, setDeclining] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [reordering, setReordering] = useState(false);
  const order = query.data;
  if (query.isLoading) return <Loading />;
  if (!order) return <div className="p-4"><ErrorState onRetry={() => query.refetch()} /></div>;
  if (reordering && order.reorder) return <DirectOrderForm listingId={order.reorder.listingId} cardRef={`re-${orderId}`} />;
  const seller = order.role === "SELLER";
  const live = ["ACCEPTED", "IN_PROGRESS", "SELLER_MARKED_DELIVERED"].includes(order.status);
  const run = async (name: string, path: string, body: object = {}) => {
    setBusy(name);
    setError("");
    try {
      const next = await api(path, "POST", body);
      if (next?.kind === "DIRECT_ORDER") qc.setQueryData(orderKey(orderId), next);
      setDeclining(false);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy("");
      for (const key of [getGetOrderQueryKey(orderId), getGetOrdersQueryKey(), ["direct-orders-awaiting"]]) void qc.invalidateQueries({ queryKey: key });
    }
  };
  const base = `/direct-orders/${encodeURIComponent(orderId)}`;
  const step = (name: string) => void run(name, `${base}/steps`, { step: name });
  const setAuto = async (on: boolean) => {
    setBusy("AUTO");
    setError("");
    try {
      await api("/direct-orders/auto-accept", "PUT", { on });
      qc.setQueryData(orderKey(orderId), { ...order, autoAccept: on });
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy("");
    }
  };
  const showCliq = async () => {
    setBusy("CLIQ");
    setError("");
    try {
      setShown((await api(`${base}/cliq`)).cliq ?? undefined);
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy("");
    }
  };
  // The carrier delivered: the seller's one remaining step is to say the money arrived.
  const moneyAsked = seller && order.status === "SELLER_MARKED_DELIVERED" && order.carrier?.current?.status === "DELIVERED";
  const headline = directOrderHeadline(order);
  const alias = cliq ?? order.payment.storedCliq ?? "";
  const needsCliq = seller && order.payment.method === "CLIQ" && !order.payment.cliqReady && (order.status === "CREATED" || (live && [null, "AWAITING_PAYMENT"].includes(order.payment.state)));
  const { place } = order.delivery;
  const toBuyer = order.delivery.method === "DELIVERY" || order.delivery.method === "SERVICE";
  const placeText = place ? [place.city, place.area, place.details].filter(Boolean).join("، ") : "";
  const cliqField = (
    <Field label="اسم CliQ أو رقمه لديك" hint="يظهر لهذا المشتري وحده بعد قبولك.">
      <Input value={alias} dir="ltr" maxLength={40} autoComplete="off" onChange={(e) => setCliq(e.target.value)} data-testid="direct-order-cliq-input" />
    </Field>
  );
  return (
    <Frame testId="direct-order-card">
      <InlineAlert tone={headline.tone} title={headline.title} testId="direct-order-status">
        {order.closedReason ?? (order.answerBy ? `مهلة القبول حتى ${new Date(order.answerBy).toLocaleString("ar-JO-u-nu-latn", { weekday: "long", hour: "numeric", minute: "2-digit" })}.` : null)}
      </InlineAlert>
      {order.reorder && (
        <Button block onClick={() => setReordering(true)} data-testid="direct-order-reorder">أرسله بالسعر المتفق عليه ({money(order.reorder.price, order.currency)})</Button>
      )}
      {moneyAsked && (
        <Button block loading={busy === "MONEY"} disabled={!!busy} onClick={() => void run("MONEY", `/orders/${encodeURIComponent(orderId)}/sold-without-code`)} data-testid="direct-order-money">وصلني ثمن الطلب، أكمل الصفقة</Button>
      )}
      <ProductLine
        title={order.title}
        imageUrl={order.imageUrl}
        detail={<>{seller ? "المشتري" : "البائع"}: {order.otherName}<br />الكمية {order.quantity}{order.options.length ? ` · ${order.options.join("، ")}` : ""} · <span className="num font-bold text-foreground">{money(order.total, order.currency)}</span></>}
      />
      <dl className="space-y-2 text-sm">
        <div><dt className="inline font-semibold">{PLACE_LABEL[order.delivery.method]}</dt><dd className="inline" data-testid="direct-order-place">{order.delivery.method === "DIGITAL" ? "يرسله البائع إليك." : placeText || (toBuyer ? "حُذف العنوان بعد انتهاء الطلب." : "اتفقا على المكان.")}</dd></div>
        {order.delivery.when && <div><dt className="inline font-semibold">الوقت: </dt><dd className="inline">{order.delivery.when}</dd></div>}
        {seller && order.status === "CREATED" && toBuyer && <p className="text-xs text-muted-foreground">يظهر العنوان الكامل ورقم المشتري بعد القبول.</p>}
        {order.status !== "CANCELLED" && <div><dt className="inline font-semibold">الدفع: </dt><dd className="inline" data-testid="direct-order-payment">{directPaymentLine(order)}</dd></div>}
      </dl>
      {order.phones.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {order.phones.map((phone) => (
            <a key={phone.e164} href={`tel:${phone.e164}`} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-border px-4 text-sm font-semibold" data-testid="direct-order-call">
              <Phone size={16} aria-hidden />{seller ? "اتصل بالمشتري" : "اتصل بالبائع"} <span dir="ltr">{phone.display}</span>
            </a>
          ))}
        </div>
      )}

      {seller && order.status === "CREATED" && !declining && (
        <div className="space-y-3">
          {needsCliq && cliqField}
          <Button block size="lg" loading={busy === "ACCEPT"} disabled={!!busy || (needsCliq && !alias.trim())} onClick={() => void run("ACCEPT", `${base}/accept`, needsCliq ? { cliq: alias.trim() } : {})} data-testid="direct-order-accept">اقبل الطلب</Button>
        </div>
      )}
      {seller && live && needsCliq && (
        <div className="space-y-3">
          {cliqField}
          <Button block loading={busy === "SHARE"} disabled={!!busy || !alias.trim()} onClick={() => void run("SHARE", `${base}/cliq`, { cliq: alias.trim() })}>أرسله إلى المشتري</Button>
        </div>
      )}
      {!seller && live && order.payment.method === "CLIQ" && order.payment.state !== "SELLER_CONFIRMED_RECEIPT" && (
        order.payment.cliqReady ? (
          <div className="space-y-3 rounded-xl border border-border p-3">
            {shown ? (
              <div className="flex items-center justify-between gap-2">
                <p className="min-w-0 text-sm">حوّل {money(order.total, order.currency)} إلى<br /><b dir="ltr" className="num break-all text-md" data-testid="direct-order-cliq">{shown}</b></p>
                <Button variant="secondary" size="sm" icon={<Copy size={16} />} onClick={() => void navigator.clipboard.writeText(shown).then(() => toast.success("نُسخ اسم CliQ"), () => toast.error("تعذر النسخ"))}>نسخ</Button>
              </div>
            ) : (
              <Button block variant="secondary" loading={busy === "CLIQ"} onClick={() => void showCliq()} data-testid="direct-order-show-cliq">أظهر CliQ البائع</Button>
            )}
            {order.payment.state === "AWAITING_PAYMENT" && shown && <Button block loading={busy === "PAID"} disabled={!!busy} onClick={() => step("PAID")} data-testid="direct-order-paid">حوّلت المبلغ</Button>}
          </div>
        ) : <p className="text-sm text-muted-foreground">ننتظر أن يرسل البائع اسم CliQ.</p>
      )}
      {order.carrier && <CarrierSection orderId={orderId} carrier={order.carrier} onOrder={(next) => qc.setQueryData(orderKey(orderId), next)} />}
      {seller && live && (
        <div className="flex flex-wrap gap-2">
          {!order.carrier?.current && order.delivery.method === "DELIVERY" && ["ACCEPTED", "REQUESTED"].includes(order.delivery.status ?? "") && <Button variant="secondary" loading={busy === "OUT"} disabled={!!busy} onClick={() => step("OUT")} data-testid="direct-order-out">خرج للتوصيل</Button>}
          {order.delivery.method === "PICKUP" && ["ACCEPTED", "REQUESTED"].includes(order.delivery.status ?? "") && <Button variant="secondary" loading={busy === "READY"} disabled={!!busy} onClick={() => step("READY")} data-testid="direct-order-ready">جاهز للاستلام</Button>}
          {order.payment.method === "CLIQ" && ["AWAITING_PAYMENT", "BUYER_REPORTED_PAID", "DISPUTED"].includes(order.payment.state ?? "") && <Button loading={busy === "RECEIVED"} disabled={!!busy} onClick={() => step("RECEIVED")} data-testid="direct-order-received">استلمت المبلغ</Button>}
          {order.payment.state === "BUYER_REPORTED_PAID" && <Button variant="secondary" loading={busy === "NOT_RECEIVED"} disabled={!!busy} onClick={() => step("NOT_RECEIVED")}>لم يصلني المبلغ</Button>}
        </div>
      )}
      {error && <InlineAlert tone="danger" testId="direct-order-error">{error}</InlineAlert>}
      {live || order.status === "DISPUTED" ? <DealClosurePanel orderId={orderId} status={order.status} moneyAsked={moneyAsked} carried={!!order.carrier?.current && order.carrier.current.status !== "DELIVERED"} /> : null}
      {seller && order.autoAccept !== null && (
        <Checkbox checked={order.autoAccept} onChange={(on) => void setAuto(on)} testId="direct-order-auto">اقبل الطلبات القادمة تلقائيًا ما دامت الكمية متوفرة</Checkbox>
      )}
      {order.status === "CREATED" && (declining ? (
        <div className="space-y-2" data-testid="direct-order-reasons">
          <p className="text-sm font-semibold">{seller ? "لماذا ترفض الطلب؟" : "لماذا تلغي الطلب؟"}</p>
          <div className="flex flex-wrap gap-2">
            {DECLINE[order.role].map((reason) => <Chip key={reason} onClick={() => void run("CANCEL", `/orders/${encodeURIComponent(orderId)}/cancel`, { reason })}>{reason}</Chip>)}
          </div>
          <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => setDeclining(false)}>تراجع</Button>
        </div>
      ) : (
        <Button block variant="ghost" icon={<X size={16} />} disabled={!!busy} onClick={() => setDeclining(true)} data-testid="direct-order-decline">{seller ? "ارفض الطلب" : "ألغِ الطلب"}</Button>
      ))}
      <p className="text-xs text-muted-foreground">رقم الطلب <span dir="ltr" className="num">{order.reference}</span> · الدفع بين المشتري والبائع مباشرة.</p>
    </Frame>
  );
}

/** One line above the conversation while a price offer waits for this person's answer. */
export function OfferStrip({ onOpen, busy }: { onOpen: (message: string) => void; busy: boolean }) {
  const waiting = useQuery<{ count: number; latest: { title: string; role: "BUYER" | "SELLER"; amount: string | null } | null }>({ queryKey: ["offers-awaiting"], queryFn: () => api("/negotiations/awaiting"), staleTime: 20_000, refetchInterval: 60_000, retry: false });
  const latest = waiting.data?.latest;
  if (!latest) return null;
  const { count } = waiting.data!;
  const heading = count > 1 ? `${count} عروض أسعار تنتظر ردك` : latest.role === "BUYER" ? "البائع ردّ على عرضك" : latest.amount ? "وصلك عرض سعر" : "مشترٍ يسأل عن أفضل سعر";
  return (
    <aside aria-label="عرض سعر ينتظر ردك" data-testid="offer-strip" className="mx-auto mb-2 flex w-[calc(100%-1.5rem)] max-w-3xl items-center gap-3 rounded-2xl border border-border bg-card p-3 text-start text-card-foreground">
      <HandCoins size={20} className="shrink-0 text-primary" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{heading}</p>
        <p className="truncate text-xs leading-5 text-muted-foreground">{latest.title}{count === 1 && latest.amount ? <> · <span className="num">{latest.amount}</span></> : null}</p>
      </div>
      <button type="button" disabled={busy} onClick={() => onOpen("شو في جديد عندي؟")} data-testid="offer-strip-open" className="min-h-11 shrink-0 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-60">افتحه</button>
    </aside>
  );
}

/** One line above the conversation while a buyer waits for this seller's answer. */
export function NewOrderStrip({ onOpen, busy }: { onOpen: (message: string) => void; busy: boolean }) {
  const waiting = useQuery<{ count: number; accepted: boolean; confirm: boolean; latest: { id: string; title: string } | null }>({ queryKey: ["direct-orders-awaiting"], queryFn: () => api("/direct-orders/awaiting"), staleTime: 20_000, refetchInterval: 60_000, retry: false });
  /** The order opened from here: it stays open while the seller works on it, after it left the strip. */
  const [opened, setOpened] = useState("");
  const latest = waiting.data?.latest;
  const sheet = (
    <Sheet open={!!opened} onOpenChange={(open) => { if (!open) setOpened(""); }} title="طلب شراء" testId="order-sheet">
      {opened && <DirectOrderCard orderId={opened} />}
    </Sheet>
  );
  if (!latest) return sheet;
  return (<>{sheet}
    <aside aria-label="طلب شراء جديد" data-testid="new-order-strip" className="mx-auto mb-2 flex w-[calc(100%-1.5rem)] max-w-3xl items-center gap-3 rounded-2xl border border-border bg-card p-3 text-start text-card-foreground">
      <ShoppingBag size={20} className="shrink-0 text-primary" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{waiting.data!.confirm ? "سُلّم الطلب، أكّد وصول ثمنه" : waiting.data!.accepted ? "طلب جديد قُبل تلقائيًا، جهّزه" : waiting.data!.count === 1 ? "طلب شراء ينتظر قبولك" : `${waiting.data!.count} طلبات تنتظر قبولك`}</p>
        <p className="truncate text-xs leading-5 text-muted-foreground">{latest.title}</p>
      </div>
      <button type="button" disabled={busy} onClick={() => (waiting.data!.count > 1 ? onOpen("طلباتي") : setOpened(latest.id))} data-testid="new-order-open" className="min-h-11 shrink-0 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground disabled:opacity-60">افتحه</button>
    </aside></>
  );
}
