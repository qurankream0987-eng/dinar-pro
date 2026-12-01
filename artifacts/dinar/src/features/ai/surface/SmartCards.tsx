import type { ReactNode } from "react";
import { BadgeCheck, Check, Minus, Plus, Store } from "lucide-react";
import { UnifiedCardShell, type UnifiedCardSize, type UnifiedCardState, type UnifiedCardTone } from "./UnifiedCardShell";
import { FactList, SurfaceBadge, SurfaceNotice, Timeline } from "./primitives";

/**
 * G2 Interactive Smart Cards — the 7 canonical conversation card types built directly on top of
 * G1's `UnifiedCardShell` and surface primitives:
 *   1. ProductCard
 *   2. StoreCard
 *   3. OptionsCard (Product Options — color, size, multi-select, quantity, unavailable, server quote)
 *   4. ComparisonCard
 *   5. ActionCard
 *   6. StatusCard
 *   7. ResultCard
 *
 * Invariants:
 * - Every price, total, availability flag, and status comes exclusively from server-provided props.
 * - Zero client-side price arithmetic or fabricated inventory.
 * - Missing fields are omitted or labeled honestly; never displays unconfirmed success.
 */

type Dir = "rtl" | "ltr" | "auto";

// ─── 1. Product Card ────────────────────────────────────────────────────────────
export interface ProductCardProps {
  title: string;
  priceLabel?: string | null;
  available?: boolean;
  sellerName?: string | null;
  city?: string | null;
  imageUrl?: string | null;
  imageAlt?: string;
  attributes?: Array<{ label: string; value: string; ltr?: boolean }>;
  state?: UnifiedCardState;
  size?: UnifiedCardSize;
  dir?: Dir;
  actionLabel?: string;
  onAction?: () => void;
  busy?: boolean;
  testId?: string;
}

export function ProductCard({
  title,
  priceLabel,
  available = true,
  sellerName,
  city,
  imageUrl,
  imageAlt,
  attributes,
  state = "READY",
  size = "MEDIUM",
  dir = "rtl",
  actionLabel,
  onAction,
  busy = false,
  testId = "smart-product-card",
}: ProductCardProps) {
  const isLtr = dir === "ltr";
  const badgeLabel = available ? (isLtr ? "Available" : "متوفر") : (isLtr ? "Unavailable" : "غير متوفر");
  const facts = [
    ...(priceLabel ? [{ label: isLtr ? "Price" : "السعر", value: priceLabel, ltr: true, emphasis: "GOLD" as const }] : []),
    ...(sellerName ? [{ label: isLtr ? "Seller" : "البائع", value: sellerName }] : []),
    ...(city ? [{ label: isLtr ? "City" : "المدينة", value: city }] : []),
    ...(attributes ?? []),
  ];

  return (
    <UnifiedCardShell
      label={title}
      size={size}
      dir={dir}
      state={state}
      tone={available ? "NEUTRAL" : "WARNING"}
      testId={testId}
      headerProps={{
        title,
        subtitle: sellerName ?? undefined,
        badge: { label: badgeLabel, tone: available ? "SUCCESS" : "WARNING" },
        icon: "TAG",
      }}
      footer={
        actionLabel && onAction ? (
          <button
            type="button"
            className="ds-card-continuity-btn"
            data-testid={`${testId}-action`}
            disabled={!available || busy || state === "DISABLED"}
            onClick={onAction}
          >
            {actionLabel}
          </button>
        ) : undefined
      }
    >
      {imageUrl && (
        <div className="overflow-hidden rounded-xl border border-border/60 bg-muted/30">
          <img src={imageUrl} alt={imageAlt ?? title} loading="lazy" className="aspect-[16/9] w-full object-cover" />
        </div>
      )}
      {facts.length > 0 && <FactList rows={facts} />}
      {!priceLabel && (
        <p className="ds-text ds-muted" data-testid={`${testId}-no-price`}>
          {isLtr ? "Price confirmed by seller." : "السعر يُؤكد من البائع."}
        </p>
      )}
    </UnifiedCardShell>
  );
}

// ─── 2. Store Card ──────────────────────────────────────────────────────────────
export interface StoreCardProps {
  name: string;
  verified?: boolean;
  city?: string | null;
  category?: string | null;
  modeLabel?: string | null;
  highlights?: Array<{ id: string; title: string; priceLabel?: string | null; available?: boolean }>;
  state?: UnifiedCardState;
  size?: UnifiedCardSize;
  dir?: Dir;
  onSelectProduct?: (id: string) => void;
  actionLabel?: string;
  onAction?: () => void;
  testId?: string;
}

export function StoreCard({
  name,
  verified = false,
  city,
  category,
  modeLabel,
  highlights,
  state = "READY",
  size = "MEDIUM",
  dir = "rtl",
  onSelectProduct,
  actionLabel,
  onAction,
  testId = "smart-store-summary-card",
}: StoreCardProps) {
  const isLtr = dir === "ltr";
  const subtitle = [category, city].filter(Boolean).join(" · ") || undefined;

  return (
    <UnifiedCardShell
      label={name}
      size={size}
      dir={dir}
      state={state}
      tone={verified ? "GOLD" : "NEUTRAL"}
      testId={testId}
      header={
        <div className="flex items-center gap-2.5">
          <span className="ds-header-icon">
            <Store size={18} aria-hidden />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <h3 className="ds-title truncate">{name}</h3>
              {verified && <BadgeCheck size={16} className="shrink-0 text-amber-500" aria-label={isLtr ? "Verified" : "موثق"} />}
            </div>
            {subtitle && <p className="ds-subtitle truncate">{subtitle}</p>}
          </div>
          {modeLabel && <SurfaceBadge label={modeLabel} tone="INFO" />}
        </div>
      }
      footer={
        actionLabel && onAction ? (
          <button type="button" className="ds-card-continuity-btn" data-testid={`${testId}-action`} onClick={onAction}>
            {actionLabel}
          </button>
        ) : undefined
      }
    >
      {highlights && highlights.length > 0 ? (
        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid={`${testId}-highlights`}>
          {highlights.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                disabled={!onSelectProduct || item.available === false}
                onClick={() => onSelectProduct?.(item.id)}
                className="flex min-h-11 w-full items-center justify-between gap-2 rounded-xl border border-border/75 bg-card/60 px-3 py-2 text-start text-xs transition hover:border-amber-400/50 disabled:opacity-55"
              >
                <span className="font-semibold text-foreground">{item.title}</span>
                <bdi className="shrink-0 font-bold tabular-nums text-amber-700 dark:text-amber-300">
                  {item.available === false ? (isLtr ? "Unavailable" : "غير متوفر") : (item.priceLabel ?? "—")}
                </bdi>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </UnifiedCardShell>
  );
}

// ─── 3. Options Card (Task 15 — Product Options UI) ───────────────────────────────
export interface ProductOptionItem {
  id: string;
  label: string;
  color?: string;
  deltaLabel?: string | null;
  priceLabel?: string | null;
  available: boolean;
  selected: boolean;
}

export interface ProductOptionGroup {
  groupId: string;
  label: string;
  style: "SWATCH" | "SIZE" | "CHIP" | "MULTI";
  options: ProductOptionItem[];
}

export interface ServerQuoteView {
  totalLabel: string;
  final: boolean;
  lines?: Array<{ label: string; amountLabel: string }>;
}

export interface OptionsCardProps {
  title: string;
  subtitle?: string;
  groups: ProductOptionGroup[];
  quantity?: number;
  minQuantity?: number;
  maxQuantity?: number;
  quote?: ServerQuoteView | null;
  busy?: boolean;
  state?: UnifiedCardState;
  size?: UnifiedCardSize;
  dir?: Dir;
  onSelectOption: (groupId: string, optionId: string, selected: boolean) => void;
  onQuantityChange?: (nextQuantity: number) => void;
  primaryActionLabel?: string;
  onPrimaryAction?: () => void;
  testId?: string;
}

export function OptionsCard({
  title,
  subtitle,
  groups,
  quantity,
  minQuantity = 1,
  maxQuantity = 99,
  quote,
  busy = false,
  state = "READY",
  size = "MEDIUM",
  dir = "rtl",
  onSelectOption,
  onQuantityChange,
  primaryActionLabel,
  onPrimaryAction,
  testId = "smart-options-card",
}: OptionsCardProps) {
  const isLtr = dir === "ltr";
  const disabled = busy || state === "DISABLED" || state === "ERROR";

  return (
    <UnifiedCardShell
      label={title}
      size={size}
      dir={dir}
      state={state}
      tone="GOLD"
      testId={testId}
      headerProps={{
        title,
        subtitle,
        badge: busy
          ? { label: isLtr ? "Updating price..." : "جاري تحديث السعر...", tone: "INFO" }
          : quote
            ? { label: quote.final ? (isLtr ? "Server total" : "إجمالي مؤكد") : (isLtr ? "Provisional" : "تقديري"), tone: quote.final ? "SUCCESS" : "GOLD" }
            : undefined,
        icon: "CART",
      }}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-3">
          {quote ? (
            <div data-testid={`${testId}-quote`}>
              <p className="text-xs text-muted-foreground">
                {isLtr ? "Total" : "الإجمالي النهائي"}
                {!quote.final && (
                  <span className="ms-1">({isLtr ? "provisional" : "تقديري من الخادم"})</span>
                )}
              </p>
              <p className="text-lg font-extrabold tabular-nums text-amber-700 dark:text-amber-300" data-testid={`${testId}-total`}>
                <bdi dir="ltr">{quote.totalLabel}</bdi>
              </p>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground" data-testid={`${testId}-no-quote`}>
              {isLtr ? "Final price is calculated by the server." : "يُحسب الإجمالي النهائي من الخادم."}
            </p>
          )}
          {primaryActionLabel && onPrimaryAction && (
            <button
              type="button"
              className="ds-card-continuity-btn"
              data-testid={`${testId}-submit`}
              disabled={disabled}
              onClick={onPrimaryAction}
            >
              {primaryActionLabel}
            </button>
          )}
        </div>
      }
    >
      <div className="space-y-3" aria-busy={busy || undefined}>
        {groups.map((group) => (
          <fieldset key={group.groupId} className="space-y-1.5" data-testid={`${testId}-group-${group.groupId}`}>
            <legend className="text-xs font-semibold text-foreground">{group.label}</legend>
            <div className="flex flex-wrap gap-2">
              {group.options.map((opt) => {
                const isMulti = group.style === "MULTI";
                const optDisabled = disabled || !opt.available;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role={isMulti ? "checkbox" : undefined}
                    aria-checked={isMulti ? opt.selected : undefined}
                    aria-pressed={!isMulti ? opt.selected : undefined}
                    aria-disabled={optDisabled || undefined}
                    disabled={optDisabled}
                    data-testid={`${testId}-opt-${group.groupId}-${opt.id}`}
                    data-available={String(opt.available)}
                    onClick={() => onSelectOption(group.groupId, opt.id, isMulti ? !opt.selected : true)}
                    className={`inline-flex min-h-11 items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                      opt.selected
                        ? "border-amber-400 bg-amber-500/15 font-semibold text-foreground"
                        : "border-border bg-card/70 text-muted-foreground hover:border-amber-400/50 hover:text-foreground"
                    } ${opt.available ? "" : "line-through opacity-50 cursor-not-allowed"}`}
                  >
                    {opt.color && (
                      <span
                        aria-hidden="true"
                        className="inline-block size-3.5 shrink-0 rounded-full border border-white/40"
                        style={{ backgroundColor: opt.color }}
                      />
                    )}
                    {isMulti && opt.selected && <Check size={13} aria-hidden />}
                    <span>{opt.label}</span>
                    {!opt.available && (
                      <span className="text-[10px] font-normal">({isLtr ? "Unavailable" : "غير متاح"})</span>
                    )}
                    {opt.available && opt.deltaLabel && (
                      <bdi dir="ltr" className="text-[11px] font-bold tabular-nums text-amber-700 dark:text-amber-300">
                        +{opt.deltaLabel}
                      </bdi>
                    )}
                    {opt.available && !opt.deltaLabel && opt.priceLabel && (
                      <bdi dir="ltr" className="text-[11px] font-bold tabular-nums text-amber-700 dark:text-amber-300">
                        {opt.priceLabel}
                      </bdi>
                    )}
                  </button>
                );
              })}
            </div>
          </fieldset>
        ))}

        {typeof quantity === "number" && onQuantityChange && (
          <div
            className="flex items-center justify-between gap-3 rounded-xl border border-border/75 bg-card/60 px-3 py-2"
            data-testid={`${testId}-quantity`}
          >
            <span className="text-xs font-semibold text-foreground">{isLtr ? "Quantity" : "الكمية"}</span>
            <div className="inline-flex items-center gap-2">
              <button
                type="button"
                aria-label={isLtr ? "Decrease quantity" : "إنقاص الكمية"}
                data-testid={`${testId}-qty-dec`}
                disabled={disabled || quantity <= minQuantity}
                onClick={() => onQuantityChange(Math.max(minQuantity, quantity - 1))}
                className="flex h-11 w-11 items-center justify-center rounded-full border border-border bg-card text-foreground disabled:opacity-40"
              >
                <Minus size={15} aria-hidden />
              </button>
              <bdi dir="ltr" className="min-w-8 text-center text-sm font-bold tabular-nums" data-testid={`${testId}-qty-value`}>
                {quantity}
              </bdi>
              <button
                type="button"
                aria-label={isLtr ? "Increase quantity" : "زيادة الكمية"}
                data-testid={`${testId}-qty-inc`}
                disabled={disabled || quantity >= maxQuantity}
                onClick={() => onQuantityChange(Math.min(maxQuantity, quantity + 1))}
                className="flex h-11 w-11 items-center justify-center rounded-full border border-border bg-card text-foreground disabled:opacity-40"
              >
                <Plus size={15} aria-hidden />
              </button>
            </div>
          </div>
        )}

        {quote?.lines && quote.lines.length > 0 && (
          <dl className="space-y-1 rounded-xl border border-border/60 bg-muted/25 p-2.5 text-xs" data-testid={`${testId}-quote-lines`}>
            {quote.lines.map((line, idx) => (
              <div key={idx} className="flex items-center justify-between gap-2">
                <dt className="text-muted-foreground">{line.label}</dt>
                <dd className="font-semibold tabular-nums text-foreground">
                  <bdi dir="ltr">{line.amountLabel}</bdi>
                </dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </UnifiedCardShell>
  );
}

// ─── 4. Comparison Card ─────────────────────────────────────────────────────────
export interface ComparisonItem {
  id: string;
  title: string;
  badge?: string;
  attributes: Record<string, string | null | undefined>;
}

export interface ComparisonCardProps {
  title: string;
  columns: Array<{ key: string; label: string }>;
  items: ComparisonItem[];
  state?: UnifiedCardState;
  size?: UnifiedCardSize;
  dir?: Dir;
  testId?: string;
}

export function ComparisonCard({
  title,
  columns,
  items,
  state = "READY",
  size = "WIDE",
  dir = "rtl",
  testId = "smart-comparison-card",
}: ComparisonCardProps) {
  const isLtr = dir === "ltr";
  const missingText = isLtr ? "N/A" : "غير متوفر";

  return (
    <UnifiedCardShell
      label={title}
      size={size}
      dir={dir}
      state={items.length === 0 && state === "READY" ? "EMPTY" : state}
      testId={testId}
      headerProps={{ title, icon: "CHART" }}
    >
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-xs">
          <thead>
            <tr className="border-b border-border/70">
              <th className="p-2 text-start font-semibold text-muted-foreground">{isLtr ? "Item" : "العنصر"}</th>
              {columns.map((col) => (
                <th key={col.key} className="p-2 text-start font-semibold text-muted-foreground">
                  {col.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id} className="border-b border-border/40 last:border-b-0">
                <td className="p-2 font-semibold text-foreground">
                  <span>{item.title}</span>
                  {item.badge && (
                    <span className="ms-1.5">
                      <SurfaceBadge label={item.badge} tone="GOLD" />
                    </span>
                  )}
                </td>
                {columns.map((col) => {
                  const val = item.attributes[col.key];
                  return (
                    <td key={col.key} className="p-2 text-foreground">
                      <bdi>{val && val.trim() ? val : missingText}</bdi>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </UnifiedCardShell>
  );
}

// ─── 5. Action Card ─────────────────────────────────────────────────────────────
export interface ActionCardProps {
  title: string;
  description: string;
  status: "PENDING_CONFIRMATION" | "BUSY" | "CONFIRMED" | "FAILED" | "CANCELLED";
  confirmLabel?: string;
  cancelLabel?: string;
  statusMessage?: string;
  onConfirm?: () => void;
  onCancel?: () => void;
  size?: UnifiedCardSize;
  dir?: Dir;
  testId?: string;
}

export function ActionCard({
  title,
  description,
  status,
  confirmLabel,
  cancelLabel,
  statusMessage,
  onConfirm,
  onCancel,
  size = "MEDIUM",
  dir = "rtl",
  testId = "smart-action-card",
}: ActionCardProps) {
  const isLtr = dir === "ltr";
  const isTerminal = status === "CONFIRMED" || status === "CANCELLED" || status === "FAILED";
  const shellState: UnifiedCardState =
    status === "BUSY" ? "LOADING" : status === "CONFIRMED" ? "SUCCESS" : status === "FAILED" ? "ERROR" : "READY";
  const tone: UnifiedCardTone =
    status === "CONFIRMED" ? "SUCCESS" : status === "FAILED" ? "DANGER" : status === "CANCELLED" ? "WARNING" : "GOLD";

  return (
    <UnifiedCardShell
      label={title}
      size={size}
      dir={dir}
      state={shellState}
      tone={tone}
      stateMessage={statusMessage}
      testId={testId}
      headerProps={{
        title,
        badge: {
          label:
            status === "CONFIRMED"
              ? isLtr ? "Confirmed" : "تم التأكيد"
              : status === "CANCELLED"
                ? isLtr ? "Cancelled" : "ملغى"
                : status === "FAILED"
                  ? isLtr ? "Failed" : "فشل التنفيذ"
                  : status === "BUSY"
                    ? isLtr ? "In progress" : "جاري التنفيذ"
                    : isLtr ? "Awaiting confirmation" : "بانتظار تأكيدك",
          tone,
        },
        icon: "HANDSHAKE",
      }}
      footer={
        !isTerminal && status !== "BUSY" ? (
          <>
            {onConfirm && (
              <button
                type="button"
                className="ds-card-continuity-btn"
                data-testid={`${testId}-confirm`}
                onClick={onConfirm}
              >
                {confirmLabel ?? (isLtr ? "Confirm" : "تأكيد")}
              </button>
            )}
            {onCancel && (
              <button
                type="button"
                className="ds-card-details-toggle"
                data-testid={`${testId}-cancel`}
                onClick={onCancel}
              >
                {cancelLabel ?? (isLtr ? "Cancel" : "إلغاء")}
              </button>
            )}
          </>
        ) : undefined
      }
    >
      <p className="ds-text">{description}</p>
    </UnifiedCardShell>
  );
}

// ─── 6. Status Card ─────────────────────────────────────────────────────────────
export interface StatusCardProps {
  title: string;
  statusLabel: string;
  tone?: UnifiedCardTone;
  updatedAt?: string;
  steps?: Array<{ label: string; state: "DONE" | "CURRENT" | "PENDING"; at?: string }>;
  note?: string;
  size?: UnifiedCardSize;
  dir?: Dir;
  testId?: string;
}

export function StatusCard({
  title,
  statusLabel,
  tone = "INFO",
  updatedAt,
  steps,
  note,
  size = "MEDIUM",
  dir = "rtl",
  testId = "smart-status-card",
}: StatusCardProps) {
  const isLtr = dir === "ltr";
  return (
    <UnifiedCardShell
      label={title}
      size={size}
      dir={dir}
      tone={tone}
      testId={testId}
      headerProps={{
        title,
        subtitle: updatedAt ? `${isLtr ? "Updated" : "آخر تحديث"}: ${updatedAt}` : undefined,
        badge: { label: statusLabel, tone },
        icon: "CLOCK",
      }}
    >
      {steps && steps.length > 0 && <Timeline label={title} steps={steps} />}
      {note && <SurfaceNotice tone={tone === "DANGER" ? "DANGER" : tone === "WARNING" ? "WARNING" : tone === "SUCCESS" ? "SUCCESS" : "INFO"} text={note} />}
    </UnifiedCardShell>
  );
}

// ─── 7. Result Card ─────────────────────────────────────────────────────────────
export interface ResultCardProps {
  title: string;
  summary: string;
  facts?: Array<{ label: string; value: ReactNode; ltr?: boolean }>;
  details?: ReactNode;
  tone?: UnifiedCardTone;
  state?: UnifiedCardState;
  size?: UnifiedCardSize;
  dir?: Dir;
  footer?: ReactNode;
  testId?: string;
}

export function ResultCard({
  title,
  summary,
  facts,
  details,
  tone = "SUCCESS",
  state = "READY",
  size = "MEDIUM",
  dir = "rtl",
  footer,
  testId = "smart-result-card",
}: ResultCardProps) {
  return (
    <UnifiedCardShell
      label={title}
      size={size}
      dir={dir}
      tone={tone}
      state={state}
      testId={testId}
      headerProps={{ title, icon: "RECEIPT" }}
      summary={<p className="ds-text">{summary}</p>}
      details={details}
      footer={footer}
    >
      {facts && facts.length > 0 && <FactList rows={facts} />}
    </UnifiedCardShell>
  );
}
