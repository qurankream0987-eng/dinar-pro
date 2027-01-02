import { ExternalLinkAction } from "./ExternalLinkAction";
import { useId, useState, type ReactNode } from "react";
import { Link } from "wouter";
import {
  ArrowDownRight, ArrowUpRight, BarChart3, Banknote, Briefcase, Check, Circle, Clock3, CreditCard, Crown, Gauge, Handshake,
  Info, MapPin, Megaphone, Minus, PencilLine, Phone, Receipt, Rocket, Send, ShoppingBag, Sparkles, Stethoscope, Store, Tag, Truck, User,
  UtensilsCrossed, X, type LucideIcon,
} from "lucide-react";
import { neonLook } from "@/lib/look";
import { resolveAssetUrl } from "@/asset-url";
import { Button, buttonClass, type ButtonVariant } from "@/ui/Button";
import { CopyPhoneButton } from "@/ui/CopyPhoneButton";
import { cn } from "@/lib/utils";
import { VALUE_SOURCE_LABELS, type SURFACE_ICONS, type SurfaceAction, type SurfaceSection, type VALUE_EMPHASES, type ValueSource } from "@workspace/api-zod/surface-composition";

/**
 * DINAR surface primitives: the one visual vocabulary every conversation card is built from.
 * They only display what they are given (text is rendered as text, never as markup) and take
 * their colours from the chat palette, so light and dark follow the app theme.
 */
type Tone = "NEUTRAL" | "INFO" | "SUCCESS" | "WARNING" | "DANGER" | "GOLD";
type IconName = (typeof SURFACE_ICONS)[number];
type Emphasis = (typeof VALUE_EMPHASES)[number];

/** One icon set, two sizes: 18px in actions, 20px beside a card title. */
const ICONS: Record<IconName, LucideIcon> = {
  CHART: BarChart3, CART: ShoppingBag, TAG: Tag, TRUCK: Truck, PIN: MapPin, HANDSHAKE: Handshake, RECEIPT: Receipt,
  SPARKLE: Sparkles, GAUGE: Gauge, MEGAPHONE: Megaphone, BRIEFCASE: Briefcase, USER: User, INFO: Info, CLOCK: Clock3,
  SEND: Send, EDIT: PencilLine, CHECK: Check, CLOSE: X, CARD: CreditCard, CASH: Banknote,
  PHONE: Phone, HEALTH: Stethoscope, FOOD: UtensilsCrossed, STORE: Store,
};
export function SurfaceIcon({ name, size = 18 }: { name?: IconName; size?: number }) {
  if (!name) return null;
  const Icon = ICONS[name];
  return <Icon size={size} strokeWidth={2} aria-hidden />;
}
type Section<T extends SurfaceSection["type"]> = Extract<SurfaceSection, { type: T }>;

const number = (value: number) => value.toLocaleString("en-US");

export function SurfaceCard({
  label,
  tone = "NEUTRAL",
  state,
  status,
  dir = "rtl",
  testId,
  card,
  className,
  children,
}: {
  label: string;
  tone?: Tone;
  state?: string;
  status?: string;
  dir?: "rtl" | "ltr" | "auto";
  testId?: string;
  /** The server envelope that governs this card; exposed as data for tests and inspection. */
  card?: { schemaVersion?: number; surfaceId?: string; lifecycle?: string };
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      dir={dir}
      aria-label={label}
      className={cn("ai-surface ds-card jc-card mt-3", className)}
      data-tone={tone}
      data-state={state}
      data-status={status}
      data-testid={testId}
      data-card-schema-version={card?.schemaVersion}
      data-card-surface-id={card?.surfaceId}
      data-card-lifecycle={card?.lifecycle}
    >
      {children}
    </section>
  );
}

export function SurfaceBadge({ label, tone = "NEUTRAL" }: { label: string; tone?: Tone }) {
  return (
    <span className="ds-badge" data-tone={tone}>
      {label}
    </span>
  );
}

export function SurfaceHeader({ title, subtitle, badge, source, icon }: Omit<Section<"header">, "type">) {
  return (
    <header className="ds-header">
      {icon && (
        <span className="ds-header-icon">
          <SurfaceIcon name={icon} size={20} />
        </span>
      )}
      <div className="min-w-0 flex-1">
        <h3 className="ds-title">{title}</h3>
        {subtitle && <p className="ds-subtitle">{subtitle}</p>}
      </div>
      {(badge || source) && (
        <div className="ds-header-aside">
          {badge && <SurfaceBadge {...badge} />}
          {source && <span className="ds-source">{source}</span>}
        </div>
      )}
    </header>
  );
}

export function SurfaceText({ text, muted, testId }: { text: string; muted?: boolean; testId?: string }) {
  return <p className={cn("ds-text", muted && "ds-muted")} dir="auto" data-testid={testId}>{text}</p>;
}

type Fact = { label: string; value: ReactNode; ltr?: boolean; emphasis?: Emphasis; testId?: string; source?: ValueSource };

/**
 * Where a value came from, in a few words («من كلامك», «محسوب», «تقدير من الصورة»). A server
 * fact or a value without a source shows nothing; the label never claims more than its source.
 */
function ValueSourceLabel({ source, as = "small" }: { source?: ValueSource; as?: "small" | "dd" }) {
  const label = source ? VALUE_SOURCE_LABELS[source] : undefined;
  if (!label) return null;
  const Tag = as;
  return <Tag className="ds-value-source ds-muted" data-source={source}>{label}</Tag>;
}

/** Label/value pairs; values are bidi-isolated so numbers and codes keep their order. */
export function FactList({ rows, className }: { rows: Fact[]; className?: string }) {
  const visible = rows.filter((row) => row.value !== undefined && row.value !== null && row.value !== "");
  if (!visible.length) return null;
  return (
    <dl className={cn("ds-facts", className)}>
      {visible.map((row, index) => (
        <div className="ds-fact" key={index}>
          <dt>{row.label}</dt>
          <dd data-emphasis={row.emphasis} data-testid={row.testId}>{row.ltr ? <bdi dir="ltr">{row.value}</bdi> : <bdi>{row.value}</bdi>}</dd>
          {/* Its own element, so the value's test id still reads the value alone. */}
          <ValueSourceLabel source={row.source} as="dd" />
        </div>
      ))}
    </dl>
  );
}

function Trend({ trend }: { trend?: "UP" | "DOWN" | "FLAT" }) {
  if (!trend) return null;
  const Icon = trend === "UP" ? ArrowUpRight : trend === "DOWN" ? ArrowDownRight : Minus;
  const label = trend === "UP" ? "ارتفاع عن الفترة السابقة" : trend === "DOWN" ? "انخفاض عن الفترة السابقة" : "دون تغيير";
  return (
    <span className="ds-trend" data-trend={trend} role="img" aria-label={label}>
      <Icon size={13} aria-hidden />
    </span>
  );
}

export function MetricGrid({ label, items }: Omit<Section<"metrics">, "type">) {
  return (
    <dl className="ds-metrics" aria-label={label} data-count={items.length}>
      {items.map((item) => (
        <div key={item.key} className="ds-metric" data-testid={item.testId}>
          <dt>{item.label}</dt>
          <dd className="ds-metric-value">
            <bdi dir="ltr">{item.value}</bdi>
            <Trend trend={item.trend} />
          </dd>
          {item.previous && (
            <dd className="ds-metric-previous">
              السابق: <bdi dir="ltr">{item.previous}</bdi>
            </dd>
          )}
        </div>
      ))}
    </dl>
  );
}

/** Allowance used against its limit; colour changes only at 80% and 100%. */
export function UsageMeter({ label, used, limit, testId }: Omit<Section<"meter">, "type">) {
  const percent = limit > 0 ? Math.round((used / limit) * 100) : null;
  const level = percent === null ? "NONE" : percent >= 100 ? "FULL" : percent >= 80 ? "HIGH" : "OK";
  return (
    <div className="ds-meter" data-testid={testId} data-level={level}>
      <div className="ds-meter-row">
        <span>{label}</span>
        <bdi dir="ltr" className="tabular-nums">
          {number(used)} / {number(limit)}
          {percent !== null ? ` · ${percent}%` : ""}
        </bdi>
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={Math.min(used, limit)}
        className="ds-meter-track"
      >
        <div className="ds-meter-fill" style={{ width: `${Math.min(100, percent ?? 0)}%` }} />
      </div>
    </div>
  );
}

/** Server-priced lines and total; nothing is added up in the browser. */
export function MoneyBreakdown({ lines, total, disclosure }: Omit<Section<"money">, "type">) {
  return (
    <div className="ds-money">
      {lines.length > 0 && <FactList rows={lines.map((item) => ({ ...item, ltr: true }))} />}
      {total && (
        <p className="ds-total" data-verified={total.verified || undefined}>
          <span>{total.label}</span>
          <bdi dir="ltr" data-testid={total.testId}>{total.value}</bdi>
          <ValueSourceLabel source={total.source} />
        </p>
      )}
      {disclosure && <p className="ds-text ds-muted">{disclosure}</p>}
    </div>
  );
}

const STEP_ICON = { DONE: Check, CURRENT: Circle, PENDING: Circle, CANCELLED: X } as const;
const STEP_STATE = { DONE: "مكتمل", CURRENT: "الحالي", PENDING: "لم يحدث بعد", CANCELLED: "ملغى" } as const;

/** Recorded events only, oldest first; future steps are marked as not yet happened. */
export function Timeline({ label, steps }: Omit<Section<"timeline">, "type">) {
  return (
    <ol className="ds-timeline" aria-label={label}>
      {steps.map((step, index) => {
        const Icon = STEP_ICON[step.state];
        return (
          <li key={index} className="ds-step" data-state={step.state} aria-current={step.state === "CURRENT" ? "step" : undefined}>
            <span className="ds-step-dot" aria-hidden>
              <Icon size={11} strokeWidth={3} />
            </span>
            <div className="min-w-0">
              <p className="ds-step-label">
                {step.label}
                <span className="sr-only"> — {STEP_STATE[step.state]}</span>
              </p>
              {(step.at || step.detail) && (
                <p className="ds-step-meta">
                  {step.at && <bdi>{step.at}</bdi>}
                  {step.at && step.detail ? " · " : ""}
                  {step.detail}
                </p>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** Horizontal bars scaled to the largest given value; the label carries the exact figure. */
export function BarList({ label, items }: Omit<Section<"bars">, "type">) {
  const max = Math.max(1, ...items.map((item) => item.value));
  return (
    <ul className="ds-bars" aria-label={label}>
      {items.map((item, index) => (
        <li key={index} className="ds-bar" data-testid={item.testId}>
          <p className="ds-bar-row">
            <span className="min-w-0 truncate" dir="auto" title={item.label}>{item.label}</span>
            <bdi className="shrink-0 tabular-nums">{item.display}</bdi>
          </p>
          <div className="ds-bar-track" aria-hidden>
            <div className="ds-bar-fill" style={{ width: `${Math.round((item.value / max) * 100)}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export function SurfaceNotice({ tone, text, testId }: { tone: Tone | "PENDING"; text: string; testId?: string }) {
  return (
    <p
      className="ds-notice"
      data-tone={tone}
      data-testid={testId}
      role={tone === "DANGER" || tone === "WARNING" || tone === "PENDING" ? "status" : undefined}
    >
      {tone === "PENDING" && <Clock3 size={14} aria-hidden />}
      {text}
    </p>
  );
}

const EMPHASIS: Record<SurfaceAction["emphasis"], ButtonVariant> = { PRIMARY: "primary", SECONDARY: "secondary", QUIET: "ghost", DANGER: "danger-soft" };

/**
 * A button only exists when it can do something: SEND needs a live conversation turn, so on
 * an older card (or while DINAR is busy) the action is not offered at all.
 */
export function SurfaceActionButton({ action, onSend }: { action: SurfaceAction; onSend?: (text: string) => void }) {
  if (action.kind === "EXTERNAL_LINK") return <ExternalLinkAction action={action} />;
  // A real tel: link to a number its owner published; the number itself stays readable (LTR).
  // «نسخ الرقم» copies the same consented number already on this card; it reveals nothing new.
  if (action.kind === "CALL")
    return (
      <>
        <a href={`tel:${action.phone}`} className={buttonClass(EMPHASIS[action.emphasis], "sm")} data-testid={action.testId} aria-label={action.label}>
          <SurfaceIcon name={action.icon ?? "PHONE"} />
          <bdi dir="ltr" className="tabular-nums">{action.display}</bdi>
        </a>
        <CopyPhoneButton phone={action.phone} display={action.display} variant="ghost" {...(action.testId ? { testId: `${action.testId}-copy` } : {})} />
      </>
    );
  if (action.kind === "NAVIGATE")
    return (
      <Link href={action.path} className={buttonClass(EMPHASIS[action.emphasis], "sm")} data-testid={action.testId}>
        <SurfaceIcon name={action.icon} />
        {action.label}
      </Link>
    );
  if (!onSend) return null;
  return (
    <Button
      size="sm"
      // A selected option reads as chosen (gold), not as a second primary action.
      variant={action.pressed ? "gold" : EMPHASIS[action.emphasis]}
      icon={<SurfaceIcon name={action.icon} />}
      aria-pressed={action.pressed === undefined ? undefined : action.pressed}
      disabled={action.disabled}
      onClick={() => onSend(action.message)}
      data-testid={action.testId}
    >
      {action.label}
    </Button>
  );
}

/**
 * Published photos of the subject as a carousel: the main image (first, as the owner ordered
 * them) shown large, thumbnails to switch, previous/next buttons and arrow keys. A photo that
 * fails to load is dropped from view (never replaced by a placeholder that looks like a product).
 */
export function Gallery({ label, items }: { label: string; items: Array<{ src: string; alt: string }> }) {
  const [broken, setBroken] = useState<ReadonlySet<string>>(() => new Set());
  const [selected, setSelected] = useState(0);
  const shown = items.filter((item) => !broken.has(item.src));
  if (!shown.length) return null;
  const index = Math.min(selected, shown.length - 1);
  const current = shown[index]!;
  const drop = (src: string) => setBroken((known) => new Set([...known, src]));
  const go = (step: number) => setSelected((index + step + shown.length) % shown.length);
  return (
    <div
      className="ds-gallery"
      role="group"
      aria-roledescription="carousel"
      aria-label={label}
      data-count={shown.length}
      data-testid="surface-gallery"
      tabIndex={shown.length > 1 ? 0 : undefined}
      onKeyDown={(event) => {
        if (shown.length < 2) return;
        // RTL-aware: the arrow that points "forward" in the reading direction moves forward.
        const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
        if (event.key === "ArrowLeft") { event.preventDefault(); go(rtl ? 1 : -1); }
        if (event.key === "ArrowRight") { event.preventDefault(); go(rtl ? -1 : 1); }
      }}
    >
      <figure className="ds-gallery-main" aria-live="polite">
        <img src={resolveAssetUrl(current.src)} alt={current.alt} decoding="async" onError={() => drop(current.src)} data-testid="surface-gallery-main" />
        {shown.length > 1 && (
          <figcaption className="ds-gallery-count" data-testid="surface-gallery-position">{index + 1} / {shown.length}</figcaption>
        )}
      </figure>
      {shown.length > 1 && (
        <>
          <div className="ds-gallery-nav">
            <button type="button" className="ds-gallery-step" aria-label="الصورة السابقة" onClick={() => go(-1)} data-testid="surface-gallery-prev">‹</button>
            <button type="button" className="ds-gallery-step" aria-label="الصورة التالية" onClick={() => go(1)} data-testid="surface-gallery-next">›</button>
          </div>
          <ul className="ds-gallery-thumbs">
            {shown.map((item, position) => (
              <li key={item.src}>
                <button
                  type="button"
                  aria-label={`الصورة ${position + 1} من ${shown.length}`}
                  aria-current={position === index ? "true" : undefined}
                  onClick={() => setSelected(position)}
                  data-testid={`surface-gallery-thumb-${position + 1}`}
                >
                  <img src={resolveAssetUrl(item.src)} alt="" loading="lazy" decoding="async" onError={() => drop(item.src)} />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** An option's main photo; hidden when it fails to load. */
function OptionImage({ src, alt }: { src: string; alt: string }) {
  const [failed, setFailed] = useState(false);
  if (failed) return null;
  return <img className="ds-option-image" src={resolveAssetUrl(src)} alt={alt} loading="lazy" decoding="async" onError={() => setFailed(true)} />;
}

export function ActionRow({ items, onSend }: { items: SurfaceAction[]; onSend?: (text: string) => void }) {
  const offered = items.filter((action) => action.kind !== "SEND" || onSend);
  if (!offered.length) return null;
  return (
    <div className="ds-actions">
      {offered.map((action, index) => (
        <SurfaceActionButton key={index} action={action} onSend={onSend} />
      ))}
    </div>
  );
}

/** One public site address, with or without https://; undefined for anything else. An Arabic domain is sent in its Latin form. */
export const linkAddress = (typed: string): string | undefined => {
  const address = typed.trim();
  if (!address || address.length > 300 || /\s/u.test(address)) return undefined;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/iu.test(address) && !/^[^/:]+:\d/u.test(address) ? address : `https://${address}`);
    if (!/^https?:$/u.test(url.protocol) || !/^(?:[a-z0-9-]+\.)+[a-z]{2,24}$/u.test(url.hostname)) return undefined;
    return /^[\x21-\x7e]+$/u.test(address) ? address : url.href;
  } catch {
    return undefined;
  }
};

export function LinkInput({ label, placeholder, submitLabel, messagePrefix, testId, onSend }: Omit<Section<"linkInput">, "type"> & { onSend: (text: string) => void }) {
  const [typed, setTyped] = useState("");
  const [refused, setRefused] = useState(false);
  const id = useId();
  return (
    <form
      className="ds-link-input"
      noValidate
      data-testid={testId}
      onSubmit={(event) => {
        event.preventDefault();
        const address = linkAddress(typed);
        setRefused(!address);
        if (!address) return;
        setTyped("");
        onSend(`${messagePrefix} ${address}`);
      }}
    >
      <label htmlFor={id}>{label}</label>
      <div>
        <input id={id} type="url" inputMode="url" dir="ltr" autoCapitalize="none" autoComplete="url" spellCheck={false} maxLength={300}
          placeholder={placeholder} value={typed} aria-invalid={refused || undefined} aria-describedby={refused ? `${id}-error` : undefined}
          onChange={(event) => { setTyped(event.target.value); setRefused(false); }} />
        <Button type="submit" size="sm">{submitLabel}</Button>
      </div>
      {refused && <p id={`${id}-error`} role="alert">اكتب رابطًا كاملًا، مثل https://mystore.com</p>}
    </form>
  );
}

function PlanIcon({ index }: { index: number }) {
  const Icon = PLAN_ICONS[index % PLAN_ICONS.length]!;
  return <span className="ds-plan-icon" aria-hidden="true"><Icon /></span>;
}

const OPTION_TINTS = ["gold", "blue", "violet"] as const;
const PLAN_ICONS = [Sparkles, Rocket, Crown] as const;

export function OptionList({ label, layout, items, onSend }: Omit<Section<"options">, "type"> & { onSend?: (text: string) => void }) {
  return (
    <ul className="ds-options" data-layout={layout} data-count={items.length} aria-label={label}>
      {items.map((item, index) => (
        <li key={item.key} className="ds-option" data-tint={neonLook ? OPTION_TINTS[index % OPTION_TINTS.length] : undefined} data-highlighted={item.highlighted || undefined} data-status={item.status} data-testid={item.testId}>
          {item.image && <OptionImage src={item.image.src} alt={item.image.alt} />}
          {neonLook && item.testId === "ai-plan" && <PlanIcon index={index} />}
          <div className="ds-option-head">
            <h4 className="ds-option-title">{item.title}</h4>
            {item.badge && <SurfaceBadge {...item.badge} />}
          </div>
          {item.subtitle && <p className="ds-option-subtitle" data-muted={item.subtitleMuted || undefined}><bdi>{item.subtitle}</bdi></p>}
          {item.benefits?.length ? <ul className="space-y-1.5 text-sm leading-6">{item.benefits.map((line) => <li key={line} className="flex gap-2"><Check size={16} aria-hidden className="mt-1 shrink-0 text-primary" /><span>{line}</span></li>)}</ul> : null}
          {item.facts?.length ? <FactList className="ds-facts-compact" rows={item.facts} /> : null}
          {item.actions?.some((action) => action.kind !== "SEND" || onSend) ? (
            <div className="ds-option-action">
              {item.actions.map((action, index) => (
                <SurfaceActionButton key={index} action={action} onSend={onSend} />
              ))}
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * For specialized renderers that keep their own forms (delivery address entry, promotion
 * budgets, commerce reviews): the same panel, fact rows and action row as composed cards.
 */
export function SurfacePanel({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <div className="ds-panel" data-testid={testId}>
      {children}
    </div>
  );
}

export function SurfaceActions({ children }: { children: ReactNode }) {
  return <div className="ds-actions">{children}</div>;
}

/** Label/value tuples as fact rows; a missing value reads "—" (DASH) or leaves its row out (HIDE). */
export function factRows(rows: [string, ReactNode][], missing: "DASH" | "HIDE" = "DASH"): Fact[] {
  return rows.map(([label, value]) => ({ label, value: missing === "DASH" ? (value ?? "—") : value }));
}
