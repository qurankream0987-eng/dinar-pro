import { useCallback, useEffect, useState, type FormEvent } from "react";
import { ShoppingBag } from "lucide-react";
import { api } from "@/account/Account";
import { Button } from "@/ui/Button";
import { SmartImage } from "@/ui/Media";
import { EmbeddedPayment, forgetCheckout, rememberCheckout, rememberedCheckout } from "./EmbeddedPayment";

/**
 * «جاسم روح بِع لي» for the seller: each product's service, the marketer's report and the limits Jassim
 * sells within, all in one conversation card. It reads the seller's own records live; the lowest price
 * goes from its field to the server and never into the conversation or to a buyer.
 */
type Rules = { active: boolean; acceptOrders: boolean; lowestPrice: string; bulkQuantity: number | null; bulkPercent: number | null; deliveryNote: string; notes: string };
type Report = { views: number; shownToSearchers: number; questionsAnswered: number; questionLimit: number; questionsOpen: number; offersCountered: number; offersAccepted: number; orders: number; advice: string[] };
type Item = { listingId: string; title: string; imageUrl: string | null; price: string | null; until: string | null; rules: Rules | null; report: Report | null };

type Store = { limit: number; until?: string; covered?: number; offers?: { product: string; title: string; priceLabel: string; basePriceLabel?: string; includes: string }[] };
type Desk = { currency: string; items: Item[]; store?: Store };

const day = (value: string) => new Date(value).toLocaleDateString("ar-u-nu-latn", { day: "numeric", month: "long" });
const EMPTY: Rules = { active: true, acceptOrders: true, lowestPrice: "", bulkQuantity: null, bulkPercent: null, deliveryNote: "", notes: "" };
const FIELD = "min-h-11 w-full rounded-lg border bg-background px-3 py-2 text-foreground";
const latin = (value: string) => value.replace(/[٠-٩]/g, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))).replace(/٫/g, ".").trim();

function LimitsForm({ item, currency, onSaved }: { item: Item; currency: string; onSaved: () => Promise<void> }) {
  const start = item.rules ?? EMPTY;
  const [lowest, setLowest] = useState(start.lowestPrice), [bulkQuantity, setBulkQuantity] = useState(start.bulkQuantity ? String(start.bulkQuantity) : ""), [bulkPercent, setBulkPercent] = useState(start.bulkPercent ? String(start.bulkPercent) : "");
  const [delivery, setDelivery] = useState(start.deliveryNote), [notes, setNotes] = useState(start.notes);
  const [active, setActive] = useState(start.active), [acceptOrders, setAcceptOrders] = useState(start.acceptOrders);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [saved, setSaved] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError(""); setSaved(false);
    try {
      await api(`/sales-agent/listings/${item.listingId}`, "PUT", {
        active, acceptOrders,
        lowestPrice: latin(lowest) || null,
        bulkQuantity: latin(bulkQuantity) ? Number(latin(bulkQuantity)) : null,
        bulkPercent: latin(bulkPercent) ? Number(latin(bulkPercent)) : null,
        deliveryNote: delivery.trim(), notes: notes.trim(),
      });
      await onSaved();
      setSaved(true);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر حفظ الحدود"); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="space-y-3" data-testid="sales-agent-form">
      <label className="block">أقل سعر تقبله للقطعة ({currency})
        <input className={FIELD} dir="ltr" inputMode="decimal" value={lowest} onChange={(event) => setLowest(event.target.value)} placeholder={item.price ?? ""} data-testid="sales-agent-lowest" />
        <span className="mt-1 block text-xs text-muted-foreground">لا يراه المشتري. اتركه فارغًا ليبقى السعر المعلن ثابتًا.</span>
      </label>
      <fieldset className="grid grid-cols-2 gap-2">
        <legend className="mb-1">خصم الكمية</legend>
        <label className="block text-xs">من كم قطعة؟
          <input className={FIELD} dir="ltr" inputMode="numeric" value={bulkQuantity} onChange={(event) => setBulkQuantity(event.target.value)} data-testid="sales-agent-bulk-quantity" />
        </label>
        <label className="block text-xs">نسبة الخصم %
          <input className={FIELD} dir="ltr" inputMode="decimal" value={bulkPercent} onChange={(event) => setBulkPercent(event.target.value)} data-testid="sales-agent-bulk-percent" />
        </label>
      </fieldset>
      <label className="block">التوصيل
        <input className={FIELD} maxLength={300} value={delivery} onChange={(event) => setDelivery(event.target.value)} placeholder="مثال: داخل عمّان بدينارين خلال يومين" data-testid="sales-agent-delivery" />
      </label>
      <label className="block">شروطك وما يسأل عنه المشترون
        <textarea className={`${FIELD} min-h-24`} maxLength={1000} value={notes} onChange={(event) => setNotes(event.target.value)} placeholder={"مثال: ضمان سنة من المحل.\nلا يوجد إرجاع بعد فتح العلبة."} data-testid="sales-agent-notes" />
      </label>
      <label className="flex min-h-11 items-center gap-2"><input type="checkbox" className="size-5" checked={acceptOrders} onChange={(event) => setAcceptOrders(event.target.checked)} />اقبل الطلبات بالسعر المعلن دون انتظاري</label>
      <label className="flex min-h-11 items-center gap-2"><input type="checkbox" className="size-5" checked={active} onChange={(event) => setActive(event.target.checked)} data-testid="sales-agent-active" />دع جاسم يرد ويفاوض عني</label>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {saved && <p role="status" data-testid="sales-agent-saved">{item.until ? "حُفظت حدودك، وجاسم يبيع ضمنها الآن." : "حُفظت حدودك، ويعمل بها جاسم عندما تبدأ الخدمة لهذا المنتج."}</p>}
      <Button type="submit" disabled={busy} data-testid="sales-agent-save">{busy ? "جارٍ الحفظ…" : "احفظ الحدود"}</Button>
    </form>
  );
}

function ReportView({ report }: { report: Report }) {
  const rows: [string, string | number][] = [
    ["شاهدوا المنتج", report.views],
    ["ظهر لمن بحث عن مثله", report.shownToSearchers],
    ["أسئلة أجبت عنها", `${report.questionsAnswered} من ${report.questionLimit}`],
    ["عروض فاوضت عليها", report.offersCountered],
    ["أسعار قبلتها ضمن حدودك", report.offersAccepted],
    ["طلبات", report.orders],
  ];
  return (
    <div className="space-y-3" data-testid="sales-agent-report">
      <dl className="space-y-1.5">
        {rows.map(([label, value]) => <div key={label} className="flex justify-between gap-3"><dt className="text-muted-foreground">{label}</dt><dd className="font-semibold tabular-nums">{value}</dd></div>)}
      </dl>
      {report.advice.length > 0 && <div>
        <h4 className="font-semibold">ما أقترحه ليبيع أسرع</h4>
        <ul className="mt-1 list-disc space-y-1 ps-5">{report.advice.map((line) => <li key={line}>{line}</li>)}</ul>
      </div>}
    </div>
  );
}

/** One payment for the seller's products together: what it covers now, or its two lengths to buy. */
function StorePackage({ store, onPaid }: { store: Store; onPaid: () => void }) {
  const [page, setPage] = useState(() => (store.offers ?? []).flatMap(({ product }) => { const url = rememberedCheckout(`store:${product}`); return url ? [{ product, url, start: false }] : []; })[0]);
  const [busy, setBusy] = useState(""), [error, setError] = useState("");
  const buy = async (product: string) => {
    setBusy(product); setError("");
    try {
      const started = await api("/account/extras/checkout", "POST", { product });
      if (!String(started.checkoutUrl).startsWith("https://")) throw new Error("تعذر فتح صفحة الدفع الآن.");
      rememberCheckout(`store:${product}`, started.checkoutUrl);
      setPage({ product, url: started.checkoutUrl, start: true });
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر فتح صفحة الدفع الآن."); } finally { setBusy(""); }
  };
  if (store.until)
    return <p className="rounded-lg border border-border p-3" data-testid="sales-store-active">باقة المتجر تعمل على {store.covered} من {store.limit} منتجًا حتى {day(store.until)}. ما تنشره بعدها يدخل فيها تلقائيًا ما دام فيها مكان.</p>;
  return (
    <section className="space-y-3 rounded-lg border border-border p-3" aria-label="باقة المتجر" data-testid="sales-store-offers">
      <div>
        <h4 className="font-bold">لكل منتجاتك بدفعة واحدة</h4>
        <p className="text-muted-foreground">يعمل البائع والمسوّق على كل منتجاتك المنشورة، حتى {store.limit} منتجًا. توفّر من المنتج الثالث، ولا تتجدد تلقائيًا.</p>
      </div>
      {store.offers?.map((offer) => (
        <div key={offer.product} className="space-y-2 border-t border-border pt-3">
          <p className="font-semibold">{offer.title}: {offer.priceLabel}</p>
          {offer.basePriceLabel && <p className="text-xs text-muted-foreground">بعد خصم المشترك من {offer.basePriceLabel}</p>}
          {page?.product === offer.product
            ? <EmbeddedPayment key={page.url} url={page.url} start={page.start} onPaid={() => { forgetCheckout(`store:${offer.product}`); onPaid(); }} />
            : <Button size="sm" variant="gold" disabled={Boolean(busy)} onClick={() => void buy(offer.product)} data-testid={`sales-store-buy-${offer.product}`}>{busy === offer.product ? "جارٍ فتح الدفع…" : "اشترِ الباقة"}</Button>}
        </div>
      ))}
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </section>
  );
}

export function SalesAgentCard({ onSend }: { onSend?: (message: string) => void }) {
  const [desk, setDesk] = useState<Desk>();
  const [chosen, setChosen] = useState(""), [error, setError] = useState("");
  const load = useCallback(async () => setDesk(await api("/sales-agent") as Desk), []);
  useEffect(() => { void load().catch((cause) => setError(cause instanceof Error ? cause.message : "تعذر تحميل البطاقة")); }, [load]);
  const item = desk?.items.find((row) => row.listingId === chosen) ?? desk?.items[0];
  return (
    <section className="ai-surface mt-3 max-w-xl space-y-3 text-sm" aria-label="جاسم روح بِع لي: البائع والمسوّق" data-testid="sales-agent-card">
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {!desk && !error && <p role="status">جارٍ تحميل منتجاتك…</p>}
      {desk && !item && <p data-testid="sales-agent-empty">لا يوجد لديك منتج منشور بعد. أرسل صورة منتجك لأجهز إعلانه.</p>}
      {desk && item && desk.store && <StorePackage key={desk.store.until ?? "offers"} store={desk.store} onPaid={() => void load().catch(() => undefined)} />}
      {desk && item && <>
        {desk.items.length > 1 && (
          <label className="block">المنتج
            <select className={FIELD} value={item.listingId} onChange={(event) => setChosen(event.target.value)} data-testid="sales-agent-product">
              {desk.items.map((row) => <option key={row.listingId} value={row.listingId}>{row.title}{row.until ? " · الخدمة تعمل" : ""}</option>)}
            </select>
          </label>
        )}
        <div className="flex items-center gap-3">
          <div className="size-14 shrink-0 overflow-hidden rounded-xl"><SmartImage src={item.imageUrl ?? undefined} alt="" fallbackIcon={ShoppingBag} /></div>
          <div className="min-w-0">
            <h3 className="truncate font-bold">{item.title}</h3>
            <p className="text-muted-foreground" data-testid="sales-agent-state">{item.until
              ? `${item.rules?.active ? "جاسم يبيع عنك" : item.rules ? "أوقفت ردّ جاسم" : "ضع حدودك ليبدأ جاسم"} حتى ${day(item.until)}`
              : "الخدمة غير مفعّلة لهذا المنتج"}</p>
          </div>
        </div>
        {!item.until && onSend && <Button variant="secondary" onClick={() => onSend(`روّج ${item.title} بنظام روح بيع لي`)} data-testid="sales-agent-start">فعّلها لهذا المنتج</Button>}
        {item.report && <ReportView report={item.report} />}
        <details open={!item.rules} key={`${item.listingId}-${Boolean(item.rules)}`}>
          <summary className="min-h-11 cursor-pointer py-2 font-medium" data-testid="sales-agent-limits">حدود البيع وشروطك</summary>
          <LimitsForm key={item.listingId} item={item} currency={desk.currency} onSaved={load} />
        </details>
      </>}
    </section>
  );
}
