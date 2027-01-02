/**
 * Structured answer cards (chart, option comparison, price card, interactive choice). The model
 * writes a fenced block such as ```dinar-chart {json}```; this file validates the JSON against a
 * small closed schema and renders it with DINAR's own components. Everything is plain text: no
 * HTML, no links, no images from model output, and nothing here can buy, pay or publish. A
 * choice only sends its label as the user's next message, which the server judges as usual.
 */
import { lazy, Suspense, useId, useMemo, useState } from "react";
import { SurfaceSectionSchema, type SurfaceSection } from "@workspace/api-zod/surface-composition";
import { type Drawing, parseDrawing } from "./explain-drawing";
import { useAccount } from "@/account/Account";
import { SharePlace } from "@/features/place/SharePlace";
import { PLACE_SAVED_MESSAGE } from "@/features/place/place";
import { ExplainDrawing } from "./ExplainDrawing";
import { textDirection } from "./rich-text";
import { DataTable, SeriesChart } from "./surface/DataPrimitives";

export const ANSWER_CARD_LANGUAGES = ["dinar-chart", "dinar-options", "dinar-price", "dinar-choice", "dinar-table", "dinar-line", "dinar-donut", "dinar-drawing", "dinar-bundle", "dinar-form", "dinar-ideas", "dinar-places", "dinar-place"] as const;
export type AnswerCardLanguage = (typeof ANSWER_CARD_LANGUAGES)[number];
export const isAnswerCardLanguage = (language: string): language is AnswerCardLanguage =>
  (ANSWER_CARD_LANGUAGES as readonly string[]).includes(language);

const DinarMap = lazy(() => import("../maps/DinarMap"));
import { COMPOSE_EVENT } from "./active-conversation-context";
export { COMPOSE_EVENT };

const str = (value: unknown, max: number) =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, max) : undefined;
const list = <T,>(value: unknown, max: number, map: (item: unknown) => T | undefined): T[] =>
  Array.isArray(value) ? value.slice(0, max).map(map).filter((item): item is T => item !== undefined) : [];

type Chart = { title?: string; unit?: string; items: { label: string; value: number }[] };
type Options = { title?: string; items: { name: string; badge?: string; summary?: string; pros: string[]; cons: string[] }[] };
type Price = { title?: string; note?: string; items: { label: string; amount: string; note?: string }[] };
type Bundle = { title?: string; currency: string; budget?: number; items: { name: string; note?: string; quantity: number; price: number }[]; total: number };
type Places = { items: { name: string; address?: string; phone?: string; site?: string; lat: number; lng: number }[] };
type Ideas = { title?: string; items: { name: string; why?: string; price?: string; image?: string; site?: string }[] };
/** Only a path our own server signed; an address from anywhere else is never loaded. */
const SIGNED_IMAGE = /^\/api\/ai\/answer-images\/[\w-]{8,1200}\.[\w-]{32}$/u;
export type Form = { title?: string; submit: string; fields: { label: string; multiple: boolean; options: string[] }[] };
type Choice = { question: string; options: string[] };
type TableCard = Extract<SurfaceSection, { type: "table" }>;
type SeriesCard = Extract<SurfaceSection, { type: "series" }>;
/** Model cards are bounded before parsing; the shared schema then bounds every field. */
const MAX_CARD_CHARS = 12_000;
const display = (value: number) => new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(value);

/**
 * A model table or chart is read with the same contract as a server card, then shown with the
 * same primitives. It is the assistant's own figures: the caption says so and it never sorts,
 * links or acts. Shapes the model writes simply ({columns:[…], rows:[[…]]}) are mapped first.
 */
function modelSection(language: "dinar-table" | "dinar-line" | "dinar-donut", raw: any): TableCard | SeriesCard | undefined {
  const source = "تقدير من المساعد، ليس من سجلات جاسم";
  if (language === "dinar-table") {
    const labels = list(raw.columns, 8, (column: any) => str(typeof column === "string" ? column : column?.label, 80));
    const rows = list(raw.rows, 30, (row: any) => (Array.isArray(row) ? row : undefined));
    const candidate = {
      type: "table",
      label: str(raw.title, 80) ?? "جدول",
      columns: labels.map((label, index) => ({ key: `c${index}`, label, kind: "TEXT" })),
      rows: rows.map((row, index) => ({
        key: `r${index}`,
        cells: labels.map((_, column) => {
          const cell = row[column];
          const text = typeof cell === "number" && Number.isFinite(cell) ? display(cell) : str(cell, 120);
          return { display: text ?? null };
        }),
      })),
      source,
    };
    const parsed = SurfaceSectionSchema.safeParse(candidate);
    return parsed.success && parsed.data.type === "table" && parsed.data.rows.length ? parsed.data : undefined;
  }
  const points = list(raw.items ?? raw.points, 24, (item: any) => {
    const label = str(item?.label, 40);
    const value = typeof item?.value === "number" && Number.isFinite(item.value) ? item.value : undefined;
    return label && value !== undefined ? { label, value, display: `${display(value)}${str(raw.unit, 16) ? ` ${str(raw.unit, 16)}` : ""}`.slice(0, 80) } : undefined;
  });
  const parsed = SurfaceSectionSchema.safeParse({
    type: "series",
    kind: language === "dinar-line" ? "LINE" : "DONUT",
    label: str(raw.title, 80) ?? "رسم بياني",
    unit: str(raw.unit, 16),
    period: str(raw.period, 80),
    source,
    points,
  });
  return parsed.success && parsed.data.type === "series" ? parsed.data : undefined;
}

export function parseAnswerCard(language: AnswerCardLanguage, code: string): Chart | Options | Price | Choice | TableCard | SeriesCard | Drawing | Bundle | Form | Ideas | Places | undefined {
  if (code.length > MAX_CARD_CHARS) return undefined;
  let raw: any;
  try { raw = JSON.parse(code); } catch { return undefined; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  switch (language) {
    case "dinar-table":
    case "dinar-line":
    case "dinar-donut":
      return modelSection(language, raw);
    case "dinar-drawing":
      return parseDrawing(raw);
    case "dinar-chart": {
      const items = list(raw.items, 12, (item: any) => {
        const label = str(item?.label, 40);
        const value = typeof item?.value === "number" && Number.isFinite(item.value) && item.value >= 0 ? item.value : undefined;
        return label && value !== undefined ? { label, value } : undefined;
      });
      return items.length >= 2 ? { title: str(raw.title, 80), unit: str(raw.unit, 16), items } : undefined;
    }
    case "dinar-options": {
      const items = list(raw.items, 6, (item: any) => {
        const name = str(item?.name, 60);
        return name ? { name, badge: str(item?.badge, 28), summary: str(item?.summary, 300), pros: list(item?.pros, 4, (p) => str(p, 120)), cons: list(item?.cons, 4, (c) => str(c, 120)) } : undefined;
      });
      return items.length >= 2 ? { title: str(raw.title, 80), items } : undefined;
    }
    case "dinar-price": {
      const items = list(raw.items, 4, (item: any) => {
        const label = str(item?.label, 50);
        const amount = str(item?.amount, 30);
        return label && amount ? { label, amount, note: str(item?.note, 80) } : undefined;
      });
      return items.length ? { title: str(raw.title, 80), note: str(raw.note, 200), items } : undefined;
    }
    case "dinar-bundle": {
      const amount = (value: unknown) => (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 10_000_000 ? value : undefined);
      const currency = str(raw.currency, 12);
      const items = list(raw.items, 12, (item: any) => {
        const name = str(item?.name, 80);
        const price = amount(item?.price);
        const quantity = Number.isInteger(item?.quantity) && item.quantity >= 1 && item.quantity <= 999 ? (item.quantity as number) : 1;
        return name && price !== undefined ? { name, note: str(item?.note, 120), quantity, price } : undefined;
      });
      // A line that cannot be read would make the total wrong, so the card is not drawn at all.
      if (!currency || items.length < 2 || items.length !== raw.items.length) return undefined;
      // The total is added up here, in thousandths; a total written by the model is never read.
      const total = items.reduce((sum, item) => sum + Math.round(item.price * 1000) * item.quantity, 0) / 1000;
      return { title: str(raw.title, 80), currency, budget: amount(raw.budget), items, total };
    }
    // Only a consent button: nothing written by the model is shown or used.
    case "dinar-place": return { items: [] };
    case "dinar-places": {
      const within = (value: unknown, most: number) => (typeof value === "number" && Math.abs(value) <= most ? value : undefined);
      const items = list(raw.items, 6, (item: any) => {
        const name = str(item?.name, 80);
        const lat = within(item?.lat, 90);
        const lng = within(item?.lng, 180);
        if (!name || lat === undefined || lng === undefined) return undefined;
        const phone = typeof item.phone === "string" && /^\+\d{8,15}$/u.test(item.phone) ? (item.phone as string) : undefined;
        const site = typeof item.site === "string" && /^https:\/\/[^\s"'<>]+$/u.test(item.site) ? (item.site as string) : undefined;
        return { name, address: str(item.address, 140), phone, site, lat, lng };
      });
      return items.length ? { items } : undefined;
    }
    case "dinar-ideas": {
      const items = list(raw.items, 6, (item: any) => {
        const name = str(item?.name, 80);
        const image = typeof item?.image === "string" && SIGNED_IMAGE.test(item.image) ? (item.image as string) : undefined;
        return name ? { name, why: str(item?.why, 200), price: str(item?.price, 40), image, site: image ? str(item?.site, 80) : undefined } : undefined;
      });
      return items.length >= 2 ? { title: str(raw.title, 80), items } : undefined;
    }
    case "dinar-form": {
      const fields = list(raw.fields, 4, (field: any) => {
        const label = str(field?.label, 40);
        const options = [...new Set(list(field?.options, 6, (option) => str(option, 40)))];
        return label && options.length >= 2 ? { label, multiple: field.multiple === true, options } : undefined;
      });
      return fields.length ? { title: str(raw.title, 120), submit: str(raw.submit, 24) ?? "تابع", fields } : undefined;
    }
    case "dinar-choice": {
      const question = str(raw.question, 160);
      const options = [...new Set(list(raw.options, 6, (o) => str(o, 60)))];
      return question && options.length >= 2 ? { question, options } : undefined;
    }
  }
}

function ChartCard({ card }: { card: Chart }) {
  const max = Math.max(...card.items.map((item) => item.value), 0) || 1;
  const format = new Intl.NumberFormat("ar", { numberingSystem: "latn", maximumFractionDigits: 2 });
  return (
    <figure className="answer-card answer-chart" data-testid="answer-chart" dir="rtl">
      {card.title && <figcaption className="answer-card-title">{card.title}</figcaption>}
      <ul>
        {card.items.map((item, index) => (
          <li key={index} style={{ ["--bar" as string]: `${(item.value / max) * 100}%`, ["--delay" as string]: `${index * 70}ms` }}>
            <span className="answer-chart-label" dir={textDirection(item.label)}>{item.label}</span>
            <span className="answer-chart-track"><span className={`answer-chart-bar tone-${index % 5}`} /></span>
            <span className="answer-chart-value">{format.format(item.value)}{card.unit ? ` ${card.unit}` : ""}</span>
          </li>
        ))}
      </ul>
    </figure>
  );
}

function OptionsCard({ card }: { card: Options }) {
  return (
    <section className="answer-card answer-options" data-testid="answer-options" dir="rtl">
      {card.title && <h4 className="answer-card-title">{card.title}</h4>}
      <ol>
        {card.items.map((item, index) => (
          <li key={index} className="answer-option">
            <span className="answer-option-mark" aria-hidden="true">{index + 1}</span>
            <div className="answer-option-body">
              <div className="answer-option-head">
                <strong dir={textDirection(item.name)}>{item.name}</strong>
                {item.badge && <span className="answer-badge">{item.badge}</span>}
              </div>
              {item.summary && <p>{item.summary}</p>}
              {(item.pros.length > 0 || item.cons.length > 0) && (
                <dl>
                  {item.pros.length > 0 && <><dt className="is-pro">ميزة</dt><dd>{item.pros.join(" · ")}</dd></>}
                  {item.cons.length > 0 && <><dt className="is-con">حد</dt><dd>{item.cons.join(" · ")}</dd></>}
                </dl>
              )}
            </div>
          </li>
        ))}
      </ol>
    </section>
  );
}

function PriceCard({ card }: { card: Price }) {
  return (
    <section className="answer-card answer-price" data-testid="answer-price" dir="rtl">
      {card.title && <h4 className="answer-card-title">{card.title}</h4>}
      <div className="answer-price-grid" style={{ ["--cols" as string]: String(card.items.length) }}>
        {card.items.map((item, index) => (
          <div key={index} className="answer-price-cell">
            <span className="answer-price-label">{item.label}</span>
            <strong className="answer-price-amount" dir="auto">{item.amount}</strong>
            {item.note && <span className="answer-price-note">{item.note}</span>}
          </div>
        ))}
      </div>
      <p className="answer-price-foot">{card.note ? `${card.note} · ` : ""}أسعار تقديرية من المساعد، ليست عرضًا في جاسم.</p>
    </section>
  );
}

function BundleCard({ card }: { card: Bundle }) {
  const money = (value: number) => <bdi>{display(value)} {card.currency}</bdi>;
  const left = card.budget === undefined ? undefined : Math.round((card.budget - card.total) * 1000) / 1000;
  return (
    <section className="answer-card answer-bundle" data-testid="answer-bundle" dir="rtl">
      {card.title && <h4 className="answer-card-title">{card.title}</h4>}
      <ul>
        {card.items.map((item, index) => (
          <li key={index}>
            <span className="answer-bundle-name">
              <span dir={textDirection(item.name)}>{item.name}</span>
              {item.quantity > 1 && <span className="answer-bundle-count"> × {item.quantity}</span>}
              {item.note && <small>{item.note}</small>}
            </span>
            <span className="answer-bundle-price">{money((Math.round(item.price * 1000) * item.quantity) / 1000)}</span>
          </li>
        ))}
      </ul>
      <p className="answer-bundle-total"><span>المجموع التقريبي</span><strong>{money(card.total)}</strong></p>
      {left !== undefined && (
        <p className={`answer-bundle-left${left < 0 ? " is-over" : ""}`}>
          <span>{left < 0 ? "فوق الميزانية" : "يبقى من الميزانية"}</span><span>{money(Math.abs(left))}</span>
        </p>
      )}
      <p className="answer-price-foot">أسعار تقريبية من المساعد، ليست عرضًا في جاسم. تأكد من السعر عند المتجر.</p>
    </section>
  );
}

function ChoiceCard({ card }: { card: Choice }) {
  const [chosen, setChosen] = useState<string>();
  return (
    <fieldset className="answer-card answer-choice" data-testid="answer-choice" dir="rtl" disabled={Boolean(chosen)}>
      <legend className="answer-card-title">{card.question}</legend>
      {card.options.map((option) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={chosen === option}
          className="answer-choice-option"
          onClick={() => {
            setChosen(option);
            window.dispatchEvent(new CustomEvent(COMPOSE_EVENT, { detail: option }));
          }}
        >
          <span className="answer-choice-dot" aria-hidden="true" />
          <span dir={textDirection(option)}>{option}</span>
        </button>
      ))}
    </fieldset>
  );
}

/** Real places, written by the server from open data (a card the model writes is removed there). The map loads on request. */
/** «شارك موقعي» inside an answer; after saving, the conversation goes on by itself. */
function PlaceCard() {
  if (!useAccount()?.placeSharing) return null;
  return (
    <section className="answer-card" data-testid="answer-place" dir="rtl">
      <SharePlace onSaved={() => window.dispatchEvent(new CustomEvent(COMPOSE_EVENT, { detail: PLACE_SAVED_MESSAGE }))} />
    </section>
  );
}

function PlacesCard({ card }: { card: Places }) {
  const [map, setMap] = useState(false);
  const markers = useMemo(() => card.items.map((item, index) => ({ id: String(index), kind: "destination" as const, point: { latitude: item.lat, longitude: item.lng }, label: item.name, text: String(index + 1) })), [card]);
  return (
    <section className="answer-card answer-places" data-testid="answer-places" dir="rtl">
      <ol>
        {card.items.map((item, index) => (
          <li key={index}>
            <span className="answer-option-mark" aria-hidden="true">{index + 1}</span>
            <div>
              <strong dir={textDirection(item.name)}>{item.name}</strong>
              {item.address && <p dir={textDirection(item.address)}>{item.address}</p>}
              <nav aria-label={item.name}>
                {item.phone && <a href={`tel:${item.phone}`} aria-label={`اتصل بـ ${item.name}`}>اتصل <bdi dir="ltr">{item.phone}</bdi></a>}
                <a href={`https://www.google.com/maps/dir/?api=1&destination=${item.lat},${item.lng}`} target="_blank" rel="noopener noreferrer nofollow">الاتجاهات</a>
                {item.site && <a href={item.site} target="_blank" rel="noopener noreferrer nofollow">الموقع</a>}
              </nav>
            </div>
          </li>
        ))}
      </ol>
      {map
        ? <Suspense fallback={<div className="answer-card-pending" aria-hidden="true" />}><DinarMap markers={markers} ariaLabel="خريطة الأماكن" height={240} fitAll testId="answer-places-map" /></Suspense>
        : <button type="button" className="answer-form-option" onClick={() => setMap(true)}>اعرض الخريطة</button>}
      <p className="answer-price-foot">بيانات مفتوحة © Overture Maps Foundation، وقد تكون قديمة. اتصل قبل أن تذهب.</p>
    </section>
  );
}

/** Ideas with pictures from the web. The only action asks جاسم to look for the thing in its own market. */
function IdeasCard({ card }: { card: Ideas }) {
  const [broken, setBroken] = useState<readonly number[]>([]);
  const [asked, setAsked] = useState<number>();
  return (
    <section className="answer-card answer-ideas" data-testid="answer-ideas" dir="rtl">
      {card.title && <h4 className="answer-card-title">{card.title}</h4>}
      <ul>
        {card.items.map((item, index) => (
          <li key={index}>
            {item.image && !broken.includes(index) && (
              <figure>
                <img src={item.image} alt={item.name} loading="lazy" decoding="async" onError={() => setBroken((now) => [...now, index])} />
                {item.site && <figcaption dir="ltr">{item.site}</figcaption>}
              </figure>
            )}
            <strong dir={textDirection(item.name)}>{item.name}</strong>
            {item.price && <span className="answer-ideas-price"><bdi>{item.price}</bdi></span>}
            {item.why && <p>{item.why}</p>}
            <button
              type="button"
              className="answer-form-option"
              aria-label={`ابحث في جاسم عن ${item.name}`}
              disabled={asked !== undefined}
              onClick={() => {
                setAsked(index);
                window.dispatchEvent(new CustomEvent(COMPOSE_EVENT, { detail: `ابحث في جاسم عن ${item.name}` }));
              }}
            >
              ابحث في جاسم
            </button>
          </li>
        ))}
      </ul>
      <p className="answer-price-foot">أفكار من الويب، ليست عروضًا في جاسم. الصور من المواقع المذكورة عليها، والسعر يتأكد عند المتجر.</p>
    </section>
  );
}

/** What a filled form says, as the user's own next message. */
export function formMessage(form: Form, chosen: string[][], details: string): string {
  const answers = form.fields.flatMap((field, index) => (chosen[index]?.length ? [`${field.label}: ${chosen[index]!.join("، ")}`] : []));
  if (details.trim()) answers.push(`تفاصيل: ${details.trim().replace(/\s+/gu, " ").slice(0, 300)}`);
  return answers.join("\n");
}

/** A few questions answered together instead of one message each. Nothing is required but one answer. */
function FormCard({ card }: { card: Form }) {
  const id = useId();
  const [chosen, setChosen] = useState<string[][]>(() => card.fields.map(() => []));
  const [details, setDetails] = useState("");
  const [sent, setSent] = useState(false);
  const message = formMessage(card, chosen, details);
  const pick = (index: number, option: string) =>
    setChosen((now) => now.map((picked, at) => {
      if (at !== index) return picked;
      if (picked.includes(option)) return picked.filter((one) => one !== option);
      return card.fields[index]!.multiple ? [...picked, option] : [option];
    }));
  return (
    <form
      className="answer-card answer-form"
      data-testid="answer-form"
      dir="rtl"
      onSubmit={(event) => {
        event.preventDefault();
        if (!message || sent) return;
        setSent(true);
        window.dispatchEvent(new CustomEvent(COMPOSE_EVENT, { detail: message }));
      }}
    >
      {card.title && <h4 className="answer-card-title">{card.title}</h4>}
      <fieldset disabled={sent}>
        {card.fields.map((field, index) => (
          <div key={index} role="group" aria-labelledby={`${id}-${index}`} className="answer-form-field">
            <span id={`${id}-${index}`} className="answer-form-label">{field.label}{field.multiple && <small> (يمكن اختيار أكثر من واحد)</small>}</span>
            <div className="answer-form-options">
              {field.options.map((option) => (
                <button key={option} type="button" aria-pressed={chosen[index]!.includes(option)} className="answer-form-option" onClick={() => pick(index, option)}>
                  <span dir={textDirection(option)}>{option}</span>
                </button>
              ))}
            </div>
          </div>
        ))}
        <label className="answer-form-field">
          <span className="answer-form-label">تفاصيل أخرى <small>(اختياري)</small></span>
          <textarea rows={2} maxLength={300} dir="auto" value={details} onChange={(event) => setDetails(event.target.value)} />
        </label>
        <button type="submit" className="answer-form-submit" disabled={!message}>{sent ? "أُرسل" : card.submit}</button>
      </fieldset>
    </form>
  );
}

/**
 * A card the model fenced as ```json (or unlabelled) instead of ```dinar-…: recognised only when
 * the JSON fits one read-only card schema by its distinctive keys; otherwise it stays a code block.
 */
export function detectAnswerCardLanguage(language: string, code: string): AnswerCardLanguage | undefined {
  if (isAnswerCardLanguage(language)) return language;
  if (language && language !== "json") return undefined;
  let raw: any;
  try { raw = JSON.parse(code); } catch { return undefined; }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const first = Array.isArray(raw.items) ? raw.items[0] : undefined;
  // Never the choice or the form: a card that sends a message needs its own explicit fence.
  const guess: AnswerCardLanguage | undefined =
    first && typeof first.value === "number" && "label" in first ? "dinar-chart"
        : first && typeof first.amount === "string" && "label" in first ? "dinar-price"
          : first && typeof first.name === "string" ? "dinar-options"
            : undefined;
  return guess && parseAnswerCard(guess, code) ? guess : undefined;
}

export function AnswerCard({ language, code }: { language: AnswerCardLanguage; code: string }) {
  const card = parseAnswerCard(language, code);
  // A card still streaming (or malformed) shows a quiet placeholder, never raw JSON.
  if (!card) return <div className="answer-card answer-card-pending" aria-hidden="true" />;
  switch (language) {
    case "dinar-chart": return <ChartCard card={card as Chart} />;
    case "dinar-options": return <OptionsCard card={card as Options} />;
    case "dinar-price": return <PriceCard card={card as Price} />;
    case "dinar-bundle": return <BundleCard card={card as Bundle} />;
    case "dinar-place": return <PlaceCard />;
    case "dinar-places": return <PlacesCard card={card as Places} />;
    case "dinar-ideas": return <IdeasCard card={card as Ideas} />;
    case "dinar-form": return <FormCard card={card as Form} />;
    case "dinar-choice": return <ChoiceCard card={card as Choice} />;
    case "dinar-drawing": return <ExplainDrawing drawing={card as Drawing} />;
    case "dinar-table": {
      const table = card as TableCard;
      return <div className="answer-card answer-data" data-testid="answer-table" dir="rtl"><DataTable label={table.label} caption={table.label} columns={table.columns} rows={table.rows} source={table.source} /></div>;
    }
    case "dinar-line":
    case "dinar-donut": {
      const series = card as SeriesCard;
      return <div className="answer-card answer-data" data-testid={`answer-${language.slice(6)}`} dir="rtl"><SeriesChart kind={series.kind} label={series.label} unit={series.unit} period={series.period} source={series.source} points={series.points} /></div>;
    }
  }
}
