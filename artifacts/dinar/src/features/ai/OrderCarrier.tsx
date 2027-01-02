/**
 * Delivery inside the order card (owner decision 2026-12-26): the party who needs a carrier compares
 * the companies and independent drivers that serve the place, picks one, and both follow it here. The
 * carrier is paid directly by whoever asked. The driver's side is DeliveryJobs: accept, set off, enter
 * the buyer's code. Names, fees, places and every state come from the server.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Phone as PhoneIcon, Truck } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/account/Account";
import { friendlyError } from "@/lib/errors";
import { Button } from "@/ui/Button";
import { ChoiceCard, Field, Input, Select } from "@/ui/Field";
import { InlineAlert, Skeleton } from "@/ui/Feedback";
import { Sheet } from "@/ui/Sheet";
import { uploadListingPhoto } from "@/features/listing-photo-upload";

type Phone = { e164: string; display: string };
/** The delivery standard's part of the card (DINAR_DELIVERY_CARD): one status, its steps, who said each. */
type Standard = { status: string; label: string; steps: { status: string; label: string; state: "done" | "current" | "ahead" }[]; timeline: { status: string; label: string; by: string; at: string; reason: string | null }[]; updatedAt: string };
type Payment = { state: "PAID" | "COLLECT" | "TRANSFER_UNCONFIRMED"; label: string; collect: string | null };
/** The independent driver's price for this order (DINAR_DELIVERY_FARE): offered, then accepted by whoever asked. */
type Fare = { amount: string; minor: number; state: "PROPOSED" | "ACCEPTED" };
/** The driver could not hand it over (DINAR_DELIVERY_PROBLEMS); the seller decides. */
type Problem = { kind: "BUYER_UNAVAILABLE" | "ADDRESS_UNREACHABLE" | "VEHICLE_BREAKDOWN"; label: string; at: string };
/** The driver's own marks (DINAR_DRIVER_STEPS): arrived to collect, arrived at the buyer, a pickup photo. */
type Steps = { atPickup: string | null; atDropoff: string | null; photo: boolean };
const clock = (at: string) => new Date(at).toLocaleTimeString("ar", { hour: "numeric", minute: "2-digit" });
const stepLine = (steps: Steps) => [steps.atPickup && `وصل للاستلام ${clock(steps.atPickup)}`, steps.photo && "صوّر الطلب عند استلامه", steps.atDropoff && `وصل للمشتري ${clock(steps.atDropoff)}`].filter(Boolean).join("، ");
export type Carrier = {
  canRequest: boolean;
  selfDelivery?: string;
  /** The seller may carry it themselves as a tracked delivery (DINAR_DELIVERY_OWN). */
  canDeliverOwn?: boolean;
  /** A pickup order waits for the seller's «جاهز» before a carrier is asked (DINAR_MERCHANT_HANDOFF). */
  waitingReady?: string;
  needsAddress: boolean;
  place: { city: string; area: string; details: string } | null;
  missed: { name: string; status: string; fareDeclined?: boolean; reason?: string } | null;
  current: { name: string; kind: "DRIVER" | "LINK" | "SYSTEM" | "OWN"; own?: boolean; canSetOff?: boolean; status: string; fee: string | null; payer: "BUYER" | "SELLER"; tracking: string | null; phone: Phone | null; canCancel: boolean; tellsCompany?: boolean; standard?: Standard | null; payment?: Payment; fare?: Fare | null; canAnswerFare?: boolean; problem?: Problem; canAnswerProblem?: boolean; steps?: Steps; custody?: string } | null;
  dropped?: { name: string; told: boolean; tracking: string | null } | null;
};
type Ask = { key: string; label: string; type: "text" | "number"; choices: string[] | null };
type Option = { id: string; kind: string; name: string; note: string | null; fee: string | null; asks: Ask[]; quotes?: boolean };
type Options = { payer: "BUYER" | "SELLER"; collect: string | null; options: Option[]; suggested: { id: string; reason: string } | null; route?: string };

const STATUS: Record<string, string> = { REQUESTED: "بانتظار رده", ACCEPTED: "قبل التوصيل", ON_THE_WAY: "الطلب معه في الطريق", DELIVERED: "سلّم الطلب" };
const OWN_STATUS: Record<string, string> = { ACCEPTED: "يوصّله البائع بنفسه", ON_THE_WAY: "خرج البائع بالطلب", DELIVERED: "سلّم البائع الطلب" };
const Call = ({ phone, label }: { phone: Phone; label: string }) => (
  <a href={`tel:${phone.e164}`} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-border px-4 text-sm font-semibold"><PhoneIcon size={16} aria-hidden />{label} <span dir="ltr">{phone.display}</span></a>
);

export function CarrierSection({ orderId, carrier, onOrder }: { orderId: string; carrier: Carrier; onOrder: (order: unknown) => void }) {
  const base = `/direct-orders/${encodeURIComponent(orderId)}`;
  const [choosing, setChoosing] = useState(false);
  const [picked, setPicked] = useState("");
  const [city, setCity] = useState(carrier.place?.city ?? "");
  const [area, setArea] = useState(carrier.place?.area ?? "");
  const [details, setDetails] = useState(carrier.place?.details ?? "");
  const [placed, setPlaced] = useState(!carrier.needsAddress || !!carrier.place?.details);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [quoted, setQuoted] = useState<{ id: string; fee: string | null } | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const where = carrier.needsAddress ? `?city=${encodeURIComponent(city.trim())}&area=${encodeURIComponent(area.trim())}` : "";
  const options = useQuery<Options>({ queryKey: ["order-carriers", orderId, placed ? where : ""], queryFn: () => api(`${base}/carriers${where}`), enabled: carrier.canRequest && placed, retry: 1, staleTime: 5 * 60_000, refetchOnWindowFocus: false });
  const send = async (name: string, path: string, body: object) => {
    setBusy(name);
    setError("");
    try {
      onOrder(await api(path, "POST", body));
      setChoosing(false);
      setPicked("");
    } catch (e) {
      setError(friendlyError(e));
      void options.refetch();
    } finally {
      setBusy("");
    }
  };
  const { current } = carrier;
  if (current)
    return (
      <div className="space-y-3 rounded-xl border border-border p-3 text-sm" data-testid="order-carrier">
        <p className="leading-6">
          <span className="inline-flex items-center gap-2 font-semibold"><Truck size={16} aria-hidden />{current.own ? OWN_STATUS[current.status] ?? STATUS[current.status] : `${current.name}: ${current.kind === "SYSTEM" && current.status === "REQUESTED" ? "وصل الطلب إلى الشركة" : STATUS[current.status]}`}</span>
          <br />
          {current.own ? "بلا موصّل خارجي، وعند التسليم يعطي المشتري رمز الاستلام." : <>{current.fee ? `الأجرة: ${current.fee}. ` : ""}{current.payer === "BUYER" ? "يدفعها المشتري" : "يدفعها البائع"} للموصّل مباشرة.</>}
          {current.tracking && <><br />رقم التتبع: <span dir="ltr" className="num select-all" data-testid="order-carrier-tracking">{current.tracking}</span></>}
        </p>
        {current.fare?.state === "PROPOSED" && (current.canAnswerFare ? (
          <section aria-label="أجرة السائق" className="space-y-2 rounded-xl bg-muted p-3" data-testid="order-carrier-fare">
            <p className="font-semibold">يطلب {current.name} أجرة <span className="num">{current.fare.amount}</span> لهذا الطلب.</p>
            <div className="flex flex-wrap gap-2">
              <Button loading={busy === "FARE_YES"} disabled={!!busy} onClick={() => void send("FARE_YES", `${base}/carrier/fare`, { accept: true, fare: current.fare!.minor })} data-testid="order-carrier-fare-accept">اقبل الأجرة {current.fare.amount}</Button>
              <Button variant="secondary" loading={busy === "FARE_NO"} disabled={!!busy} onClick={() => void send("FARE_NO", `${base}/carrier/fare`, { accept: false })} data-testid="order-carrier-fare-decline">ارفضها واختر غيره</Button>
            </div>
            <p className="text-xs text-muted-foreground">يبدأ التوصيل بعد قبولك، ويرى الطرفان والسائق الأجرة نفسها.</p>
          </section>
        ) : <p className="text-sm" data-testid="order-carrier-fare-waiting">يطلب {current.name} أجرة <span className="num">{current.fare.amount}</span>، بانتظار موافقة من طلب التوصيل.</p>)}
        {current.problem && (
          <div className="space-y-2" data-testid="order-carrier-problem">
            <InlineAlert tone="warning">{current.problem.label}. {current.canAnswerProblem ? (current.problem.kind === "VEHICLE_BREAKDOWN" ? "تواصل معه أو قرّر: اطلب سائقًا بديلًا يستلمه منه، أو يعيده إليك. لن يسلّمه لغير المشتري." : "تواصل معه أو قرّر: يحاول مرة ثانية، أو يعيده إليك. لن يسلّمه لغير المشتري.") : "تواصل مع السائق، والقرار للبائع."}</InlineAlert>
            {current.canAnswerProblem && (
              <div className="flex flex-wrap gap-2">
                {current.problem.kind === "VEHICLE_BREAKDOWN"
                  ? <Button loading={busy === "REASSIGN"} disabled={!!busy} onClick={() => void send("REASSIGN", `${base}/carrier/problem`, { decision: "REASSIGN" })} data-testid="order-carrier-problem-reassign">اطلب سائقًا بديلًا</Button>
                  : <Button loading={busy === "RETRY"} disabled={!!busy} onClick={() => void send("RETRY", `${base}/carrier/problem`, { decision: "RETRY" })} data-testid="order-carrier-problem-retry">يحاول مرة ثانية</Button>}
                <Button variant="secondary" loading={busy === "RETURN"} disabled={!!busy} onClick={() => void send("RETURN", `${base}/carrier/problem`, { decision: "RETURN" })} data-testid="order-carrier-problem-return">يعيده إليّ</Button>
              </div>
            )}
          </div>
        )}
        {current.custody && <p className="text-sm" data-testid="order-carrier-custody">{current.custody}</p>}
        {current.steps && stepLine(current.steps) && <p className="text-xs text-muted-foreground" data-testid="order-carrier-steps">{stepLine(current.steps)}</p>}
        {current.standard && <TrackingSteps standard={current.standard} />}
        {current.payment && <p className="text-sm" data-testid="order-carrier-payment">{current.payment.label}</p>}
        {(current.phone || current.canCancel || current.canSetOff) && (
          <div className="flex flex-wrap gap-2">
            {current.canSetOff && <Button loading={busy === "OWN_WAY"} disabled={!!busy} onClick={() => void send("OWN_WAY", `${base}/carrier/own`, { step: "ON_THE_WAY" })} data-testid="order-carrier-own-way">خرجت للتوصيل</Button>}
            {current.phone && <Call phone={current.phone} label="اتصل بالموصّل" />}
            {current.canCancel && <Button variant="ghost" loading={busy === "CANCEL"} onClick={() => void send("CANCEL", `${base}/carrier/cancel`, {})} data-testid="order-carrier-cancel">{current.kind === "SYSTEM" ? "اختر غيره" : current.own ? "اطلب موصّلًا بدلًا من ذلك" : "ألغِ التوصيل"}</Button>}
          </div>
        )}
        {current.kind === "SYSTEM" && current.canCancel && <p className="text-xs text-muted-foreground">{current.tellsCompany ? "إن اخترت غيره أبلغ جاسم الشركة بالإلغاء." : "إن اخترت غيره فألغِ الطلب لدى الشركة أيضًا."}</p>}
        {error && <InlineAlert tone="danger">{error}</InlineAlert>}
      </div>
    );
  const dropped = carrier.dropped && (
    <div data-testid="order-carrier-dropped">
      <InlineAlert tone={carrier.dropped.told ? "success" : "warning"}>
        {carrier.dropped.told ? `أبلغ جاسم ${carrier.dropped.name} بإلغاء التوصيل، واستلم نظامها الإلغاء.` : `لم يؤكد نظام ${carrier.dropped.name} الإلغاء. ألغِه لديها${carrier.dropped.tracking ? ` برقم التتبع ${carrier.dropped.tracking}` : ""}.`}
      </InlineAlert>
    </div>
  );
  if (!carrier.canRequest) return carrier.waitingReady ? <p className="text-sm text-muted-foreground" data-testid="order-carrier-waiting-ready">{carrier.waitingReady}</p> : dropped || null;
  const all = options.data?.options ?? [];
  const chosen = all.find((option) => option.id === picked);
  const best = all.find((option) => option.id === options.data?.suggested?.id);
  const address = carrier.needsAddress ? { address: { city: city.trim(), area: area.trim(), details: details.trim() } } : {};
  const mine = (option: Option) => Object.fromEntries(option.asks.map((ask) => [ask.key, (answers[ask.key] ?? "").trim()]));
  const ask = (option: Option) => send("ASK", `${base}/carrier`, { option: option.id, ...address, ...(option.asks.length ? { answers: mine(option) } : {}) });
  const answered = !chosen || chosen.asks.every((item) => (answers[item.key] ?? "").trim());
  const fee = chosen && quoted?.id === chosen.id ? quoted.fee : chosen?.fee;
  const quote = async (option: Option) => {
    setBusy("QUOTE");
    setError("");
    try {
      const result: { fee: string | null } = await api(`${base}/carriers/quote`, "POST", { option: option.id, answers: mine(option), ...(carrier.needsAddress ? { city: city.trim(), area: area.trim() } : {}) });
      setQuoted({ id: option.id, fee: result.fee });
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      setBusy("");
    }
  };
  const terms = options.data && (
    <p className="text-xs leading-5 text-muted-foreground">
      {options.data.payer === "BUYER" ? "تدفع أجرته أنت" : "أنت من يدفع أجرته"} مباشرة، ولا تمر بجاسم. يرى العنوان والأرقام بعد قبوله.
      {options.data.collect ? ` يستلم من المشتري ${options.data.collect} ويسلّمها للبائع.` : ""}
      {options.data.route ? ` توصيل بين مدينتين: ${options.data.route}، ويظهر من يذهب إليها فقط.` : ""}
      {carrier.selfDelivery && <><br /><span data-testid="order-carrier-self">{carrier.selfDelivery}</span></>}
    </p>
  );
  const own = carrier.canDeliverOwn && (
    <Button variant="secondary" loading={busy === "OWN"} disabled={!!busy} onClick={() => void send("OWN", `${base}/carrier/own`, { step: "START" })} data-testid="order-carrier-own">سأوصّله بنفسي</Button>
  );
  return (
    <div className="space-y-3">
      {dropped}
      {carrier.missed && <InlineAlert tone="warning">{carrier.missed.status === "EXPIRED" ? `لم يرد ${carrier.missed.name}.` : carrier.missed.fareDeclined ? `رفضت أجرة ${carrier.missed.name}.` : `لم يقبل ${carrier.missed.name} التوصيل${carrier.missed.reason ? `: ${carrier.missed.reason}` : ""}.`} اختر غيره.</InlineAlert>}
      {placed && carrier.needsAddress && (
        <p className="text-sm leading-6">يصلك إلى: {city}، {area} <button type="button" onClick={() => { setPlaced(false); setChoosing(true); }} className="min-h-11 px-2 font-semibold text-primary" data-testid="carrier-place-change">غيّر العنوان</button></p>
      )}
      {!placed && !choosing ? (
        <Button block variant="secondary" icon={<Truck size={18} />} onClick={() => setChoosing(true)} data-testid="order-carrier-open">اطلب من يوصله إليك</Button>
      ) : !placed ? (
        <form className="space-y-3" onSubmit={(event) => { event.preventDefault(); setPlaced(true); setChoosing(false); setPicked(""); }}>
          <div className="grid grid-cols-2 gap-3">
            <Field label="المدينة"><Input required minLength={2} maxLength={100} value={city} onChange={(e) => setCity(e.target.value)} data-testid="carrier-city" /></Field>
            <Field label="المنطقة"><Input required minLength={2} maxLength={100} value={area} onChange={(e) => setArea(e.target.value)} data-testid="carrier-area" /></Field>
          </div>
          <Field label="الشارع والبناية"><Input required minLength={3} maxLength={300} value={details} onChange={(e) => setDetails(e.target.value)} data-testid="carrier-details" /></Field>
          <Button block type="submit" data-testid="carrier-place-next">اعرض الموصّلين</Button>
        </form>
      ) : options.isLoading ? (
        <div className="space-y-2"><div aria-busy="true" aria-label="جارٍ البحث عن موصّلين"><Skeleton className="h-28 w-full rounded-xl" /></div>{own}</div>
      ) : options.isError ? (
        <div className="space-y-2"><InlineAlert tone="danger">{friendlyError(options.error)}</InlineAlert>{own}</div>
      ) : !all.length ? (
        <div className="space-y-2"><p className="text-sm text-muted-foreground" data-testid="order-carrier-none">لا يوجد موصّل متاح في هذه المنطقة الآن.{carrier.selfDelivery && <> <span data-testid="order-carrier-self">{carrier.selfDelivery}</span></>}</p>{own}</div>
      ) : !choosing && best ? (
        <section aria-label="موصّل يقترحه جاسم" className="space-y-3 rounded-xl border border-border p-3" data-testid="order-carrier-suggested">
          <p className="text-sm leading-6">
            <span className="inline-flex items-center gap-2 font-semibold"><Truck size={16} aria-hidden />يقترح جاسم: {best.name}</span>
            <br />
            {[best.note, best.fee ?? (best.asks.length ? "يحتاج بيانات قليلة منك" : "اسأله عن الأجرة"), options.data!.suggested!.reason].filter(Boolean).join(" · ")}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button loading={busy === "ASK"} disabled={!!busy} onClick={() => (best.asks.length ? (setPicked(best.id), setChoosing(true)) : void ask(best))} data-testid="order-carrier-suggested-send">{best.asks.length ? "أكمل الطلب" : "اطلب التوصيل منه"}</Button>
            {all.length > 1 && <Button variant="secondary" disabled={!!busy} onClick={() => setChoosing(true)} data-testid="order-carrier-open">خيارات أخرى ({all.length - 1})</Button>}
            {own}
          </div>
          {terms}
        </section>
      ) : (
        <>
          <div role="radiogroup" aria-label="من يوصل الطلب؟" className="space-y-2">
            {all.map((option) => (
              <ChoiceCard key={option.id} name="order-carrier" value={option.id} selected={picked === option.id} onSelect={() => { setPicked(option.id); setQuoted(null); }} title={option.name} description={[option.note, option.fee ?? (option.quotes ? "يحسب الأجرة بعد بيانات الطرد" : "اسأله عن الأجرة")].filter(Boolean).join(" · ")} testId="order-carrier-option" />
            ))}
          </div>
          {!!chosen?.asks.length && (
            <fieldset className="space-y-3 rounded-xl border border-border p-3" data-testid="order-carrier-asks">
              <legend className="px-1 text-sm font-semibold">تحتاجه {chosen.name}</legend>
              {chosen.asks.map((item) => {
                const change = (value: string) => { setAnswers({ ...answers, [item.key]: value }); setQuoted(null); };
                return (
                  <Field key={item.key} label={item.label}>
                    {item.choices
                      ? <Select value={answers[item.key] ?? ""} onChange={(e) => change(e.target.value)} data-testid="order-carrier-ask"><option value="">اختر</option>{item.choices.map((choice) => <option key={choice} value={choice}>{choice}</option>)}</Select>
                      : <Input value={answers[item.key] ?? ""} maxLength={200} inputMode={item.type === "number" ? "decimal" : undefined} onChange={(e) => change(e.target.value)} data-testid="order-carrier-ask" />}
                  </Field>
                );
              })}
              {chosen.quotes && (quoted?.id === chosen.id
                ? <p role="status" className="text-sm font-semibold" data-testid="order-carrier-quote">{quoted.fee ?? "لم تعرض الشركة أجرة. اسألها قبل الطلب."}</p>
                : <Button variant="secondary" loading={busy === "QUOTE"} disabled={!answered || !!busy} onClick={() => void quote(chosen)} data-testid="order-carrier-quote-ask">اعرض الأجرة والمدة</Button>)}
            </fieldset>
          )}
          {terms}
          {own}
          <Button block loading={busy === "ASK"} disabled={!chosen || !answered || !!busy} onClick={() => chosen && void ask(chosen)} data-testid="order-carrier-send">{chosen ? `اطلب التوصيل من ${chosen.name}${fee ? ` (${fee})` : ""}` : "اختر موصّلًا"}</Button>
        </>
      )}
      {error && <InlineAlert tone="danger" testId="order-carrier-error">{error}</InlineAlert>}
    </div>
  );
}

type Place = { city: string; area: string; details: string | null; phone: Phone | null };
type Job = { id: string; status: "REQUESTED" | "ACCEPTED" | "ON_THE_WAY"; title: string; quantity: number; pickup: Place; dropoff: Place; fee: string | null; payer: "BUYER" | "SELLER"; collect: string | null; answerBy: string | null; payment?: Payment; fare?: Fare | null; problem?: Problem | null; canBreakdown?: boolean; carrying?: number; steps?: Steps; photoRequired?: boolean };

/** One line of steps the three parties see alike, and who said the latest one. */
function TrackingSteps({ standard }: { standard: Standard }) {
  const last = standard.timeline.at(-1);
  const ended = !standard.steps.some((step) => step.status === standard.status);
  return (
    <div className="space-y-2" data-testid="order-carrier-standard">
      <ol className="flex flex-wrap gap-1 text-xs" aria-label="مراحل التوصيل">
        {standard.steps.map((step) => (
          <li key={step.status} aria-current={step.state === "current" ? "step" : undefined} className={`rounded-full px-2 py-1 ${step.state === "ahead" ? "bg-muted text-muted-foreground" : step.state === "current" ? "bg-primary text-primary-foreground" : "bg-primary/15"}`}>{step.label}</li>
        ))}
      </ol>
      {ended && <InlineAlert tone="warning" testId="order-carrier-ended">{standard.label}{last?.reason ? `: ${last.reason}` : ""}</InlineAlert>}
      {last && <p className="text-xs text-muted-foreground">آخر تحديث من {last.by}، <time dateTime={last.at}>{new Date(last.at).toLocaleString("ar", { hour: "numeric", minute: "2-digit", day: "numeric", month: "short" })}</time></p>}
    </div>
  );
}
const line = (place: Place) => [place.city, place.area, place.details].filter(Boolean).join("، ");

/** One line above the driver's conversation while they have deliveries, and the deliveries themselves. */
export function DeliveryJobs({ open, onOpenChange: setOpen }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const qc = useQueryClient();
  const query = useQuery<{ jobs: Job[] }>({ queryKey: ["delivery-jobs"], queryFn: () => api("/delivery-jobs"), staleTime: 20_000, refetchInterval: (running) => (running.state.data?.jobs.length ? 20_000 : 60_000), refetchOnWindowFocus: "always", retry: false });
  const [codes, setCodes] = useState<Record<string, string>>({});
  const [fares, setFares] = useState<Record<string, string>>({});
  const [photos, setPhotos] = useState<Record<string, string>>({});
  const [declining, setDeclining] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const jobs = query.data?.jobs ?? [];
  if (!jobs.length && !open) return null;
  const act = async (job: Job, action: string, problem?: Problem["kind"], reason?: string) => {
    setBusy(job.id + action);
    setError("");
    try {
      qc.setQueryData(["delivery-jobs"], await api(`/delivery-jobs/${encodeURIComponent(job.id)}`, "POST", { action, ...(action === "DELIVERED" ? { code: codes[job.id] } : action === "QUOTE" ? { fare: (fares[job.id] ?? "").trim() } : {}), ...(problem ? { problem } : {}), ...(action === "DECLINE" && reason ? { reason } : {}), ...(action === "ON_THE_WAY" && photos[job.id] ? { photo: photos[job.id] } : {}) }));
      if (action === "DELIVERED") toast.success(`تم التسليم: «${job.title}». أبلغت البائع والمشتري.`);
    } catch (e) {
      setError(friendlyError(e));
      void query.refetch();
    } finally {
      setBusy("");
    }
  };
  const fresh = jobs.filter((job) => job.status === "REQUESTED").length;
  return (
    <>
      {jobs.length > 0 && (
        <aside aria-label="طلبات التوصيل" data-testid="delivery-jobs-strip" className="mx-auto mb-2 flex w-[calc(100%-1.5rem)] max-w-3xl items-center gap-3 rounded-2xl border border-border bg-card p-3 text-start text-card-foreground">
          <Truck size={20} className="shrink-0 text-primary" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold">{fresh ? (fresh === 1 ? "طلب توصيل ينتظر ردك" : `${fresh} طلبات توصيل تنتظر ردك`) : jobs.some((job) => job.status === "ACCEPTED") ? "توصيل قبلته، استلمه من البائع" : "أنت في الطريق إلى المشتري"}</p>
            <p className="truncate text-xs leading-5 text-muted-foreground">من {jobs[0]!.pickup.area || jobs[0]!.pickup.city} إلى {jobs[0]!.dropoff.area || jobs[0]!.dropoff.city}</p>
          </div>
          <button type="button" onClick={() => setOpen(true)} data-testid="delivery-jobs-open" className="min-h-11 shrink-0 rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground">افتحه</button>
        </aside>
      )}
      <Sheet open={open} onOpenChange={setOpen} title="طلبات التوصيل">
        <div className="space-y-4 p-4 text-start" dir="rtl">
          {error && <InlineAlert tone="danger" testId="delivery-job-error">{error}</InlineAlert>}
          {!jobs.length && <p className="text-sm text-muted-foreground">لا توجد طلبات توصيل الآن.</p>}
          {jobs.map((job) => (
            <section key={job.id} className="space-y-3 rounded-xl border border-border p-3" data-testid="delivery-job">
              <h3 className="text-md font-semibold">{job.title}{job.quantity > 1 ? ` × ${job.quantity}` : ""}</h3>
              <p className="text-sm leading-6">
                <b>من:</b> {line(job.pickup)}<br />
                <b>إلى:</b> {line(job.dropoff)}<br />
                <b>الأجرة:</b> {job.fare ? job.fare.amount : job.fee ?? ("fare" in job ? "اكتبها أدناه" : "اتفقا عليها")}، {job.payer === "BUYER" ? "من المشتري" : "من البائع"}
                {job.payment ? <><br /><b>ثمن الطلب:</b> <span data-testid="delivery-job-payment">{job.payment.label}</span></> : job.collect && <><br /><b>استلم من المشتري:</b> <span className="num">{job.collect}</span> وسلّمها للبائع</>}
              </p>
              {job.status === "REQUESTED" && job.carrying ? <p className="text-xs text-muted-foreground" data-testid="delivery-job-carrying">معك الآن {job.carrying === 1 ? "توصيل لم ينته" : `${job.carrying} توصيلات لم تنته`}، فتأكد أن الوقت يكفي قبل القبول.</p> : null}
              {declining === job.id && (
                <div className="flex flex-wrap gap-2" role="group" aria-label="سبب الاعتذار" data-testid="delivery-job-reasons">
                  {([["BUSY", "مشغول الآن"], ["FAR", "بعيد عني"], ["PRICE", "الأجرة لا تناسبني"], ["VEHICLE", "مركبتي لا تناسب"], ["OTHER", "سبب آخر"]] as const).map(([key, label]) => (
                    <Button key={key} variant="ghost" disabled={!!busy} onClick={() => { setDeclining(""); void act(job, "DECLINE", undefined, key); }}>{label}</Button>
                  ))}
                </div>
              )}
              {job.steps && stepLine(job.steps) && <p className="text-xs text-muted-foreground">{stepLine(job.steps)}</p>}
              {job.problem && <InlineAlert tone="warning" testId="delivery-job-problem">أبلغت الطرفين: {job.problem.label}. انتظر قرار البائع، ولا تسلّم الطلب لغير المشتري.</InlineAlert>}
              {job.status !== "REQUESTED" && (
                <InlineAlert tone="info" testId="delivery-job-status" title={job.status === "ACCEPTED" ? "قبلت التوصيل" : "أنت في الطريق إلى المشتري"}>
                  {job.status === "ACCEPTED" ? "استلمه من البائع، ثم أخبرنا أنك في الطريق." : "عند التسليم خذ الرمز من المشتري وأدخله هنا."}
                </InlineAlert>
              )}
              {job.status === "REQUESTED" && "fare" in job ? (
                <div className="space-y-2" data-testid="delivery-job-fare">
                  {job.fare?.state === "PROPOSED" && <p role="status" className="text-sm font-semibold" data-testid="delivery-job-fare-sent">عرضت <span className="num">{job.fare.amount}</span>، بانتظار موافقة من طلب التوصيل.</p>}
                  <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); void act(job, "QUOTE"); }}>
                    <Field label={job.fare ? "غيّر أجرتك" : "أجرتك لهذا الطلب"}><Input value={fares[job.id] ?? ""} inputMode="decimal" dir="ltr" maxLength={12} onChange={(e) => setFares({ ...fares, [job.id]: e.target.value })} data-testid="delivery-job-fare-input" /></Field>
                    <Button type="submit" loading={busy === `${job.id}QUOTE`} disabled={!(fares[job.id] ?? "").trim() || !!busy} data-testid="delivery-job-fare-send">{job.fare ? "أرسل الأجرة الجديدة" : "اعرض أجرتي"}</Button>
                    <Button variant="secondary" disabled={!!busy} onClick={() => ("steps" in job ? setDeclining(declining === job.id ? "" : job.id) : void act(job, "DECLINE"))} data-testid="delivery-job-decline">اعتذر</Button>
                  </form>
                </div>
              ) : job.status === "REQUESTED" ? (
                <div className="flex gap-2">
                  <Button loading={busy === `${job.id}ACCEPT`} disabled={!!busy} onClick={() => void act(job, "ACCEPT")} data-testid="delivery-job-accept">اقبل التوصيل</Button>
                  <Button variant="secondary" disabled={!!busy} onClick={() => ("steps" in job ? setDeclining(declining === job.id ? "" : job.id) : void act(job, "DECLINE"))} data-testid="delivery-job-decline">اعتذر</Button>
                </div>
              ) : (
                <>
                  <div className="flex flex-wrap gap-2">
                    {job.pickup.phone && <Call phone={job.pickup.phone} label="البائع" />}
                    {job.dropoff.phone && <Call phone={job.dropoff.phone} label="المشتري" />}
                  </div>
                  {"problem" in job && !job.problem && (
                    <div className="flex flex-wrap gap-2">
                      <Button variant="ghost" disabled={!!busy} onClick={() => void act(job, "PROBLEM", "BUYER_UNAVAILABLE")} data-testid="delivery-job-no-buyer">المشتري غير موجود</Button>
                      <Button variant="ghost" disabled={!!busy} onClick={() => void act(job, "PROBLEM", "ADDRESS_UNREACHABLE")} data-testid="delivery-job-no-address">لم أجد العنوان</Button>
                      {job.canBreakdown && <Button variant="ghost" disabled={!!busy} onClick={() => void act(job, "PROBLEM", "VEHICLE_BREAKDOWN")} data-testid="delivery-job-breakdown">تعطلت مركبتي</Button>}
                    </div>
                  )}
                  {job.steps && job.status === "ACCEPTED" && !job.steps.atPickup && <Button variant="ghost" disabled={!!busy} onClick={() => void act(job, "AT_PICKUP")} data-testid="delivery-job-at-pickup">وصلت للاستلام</Button>}
                  {job.steps && job.status === "ON_THE_WAY" && !job.steps.atDropoff && <Button variant="ghost" disabled={!!busy} onClick={() => void act(job, "AT_DROPOFF")} data-testid="delivery-job-at-dropoff">وصلت للمشتري</Button>}
                  {job.steps && job.status === "ACCEPTED" && (
                    <Field label={job.photoRequired ? "صوّر الطلب عند استلامه (مطلوب لهذا النوع)" : "صورة الطلب عند الاستلام (اختيارية)"}>
                      <Input type="file" accept="image/*" capture="environment" disabled={!!busy} onChange={async (e) => { const file = e.target.files?.[0]; if (!file || busy) return; setBusy(`${job.id}PHOTO`); try { const path = await uploadListingPhoto(file); setPhotos((held) => ({ ...held, [job.id]: path })); } catch (err) { setError(friendlyError(err)); } finally { setBusy(""); } }} data-testid="delivery-job-photo" />
                    </Field>
                  )}
                  {job.status === "ACCEPTED" && <Button variant="secondary" loading={busy === `${job.id}ON_THE_WAY`} disabled={!!busy || Boolean(job.photoRequired && !photos[job.id])} onClick={() => void act(job, "ON_THE_WAY")} data-testid="delivery-job-way">استلمته وأنا في الطريق</Button>}
                  <Field label="رمز التسليم من المشتري" hint="أربعة أرقام تظهر للمشتري. أدخلها عند التسليم.">
                    <Input value={codes[job.id] ?? ""} inputMode="numeric" autoComplete="one-time-code" maxLength={4} dir="ltr" onChange={(e) => setCodes({ ...codes, [job.id]: e.target.value.replace(/\D/g, "").slice(0, 4) })} data-testid="delivery-job-code" />
                  </Field>
                  <Button block loading={busy === `${job.id}DELIVERED`} disabled={(codes[job.id] ?? "").length !== 4 || !!busy} onClick={() => void act(job, "DELIVERED")} data-testid="delivery-job-done">سلّمت الطلب</Button>
                </>
              )}
            </section>
          ))}
        </div>
      </Sheet>
    </>
  );
}
