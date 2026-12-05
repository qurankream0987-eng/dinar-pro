import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { getGetListingsQueryKey } from "@workspace/api-client-react";
import { OWN_LISTINGS } from "@/lib/marketplace";
import { Button } from "@/ui/Button";
import { PendingNotice } from "./SmartSurfaces";
import type { AiOptionsPreview } from "./ai-api";

/**
 * The seller's product options, reviewed in the conversation.
 *
 * The card edits a DRAFT only: nothing is sent until «حفظ الخيارات». On save the server validates
 * (ListingOptionsInput + setListingOptions) and prices every choice itself; the buyer price shown
 * here is a preview of the server's rule (base + differences), never a price the browser can set.
 */

const KIND_LABELS: Record<AiOptionsPreview["groups"][number]["kind"], string> = {
  SIZE: "مقاس",
  COLOR: "لون",
  VARIANT: "نوع",
  CAPACITY: "سعة",
  MATERIAL: "خامة",
  DIMENSION: "أبعاد",
  ADDON: "إضافة",
  CUSTOM: "مجموعة خاصة",
};

const STATUS_LABEL: Record<AiOptionsPreview["status"], string> = {
  PENDING: "",
  CONFIRMED: "تم حفظ الخيارات.",
  CANCELLED: "أُلغيت المراجعة دون حفظ.",
  EXPIRED: "انتهت صلاحية المراجعة؛ اطلب الخيارات من جديد.",
};

type DraftValue = { id?: string; label: string; delta: string; available: boolean; colorHex?: string };
type DraftGroup = {
  id?: string;
  kind: AiOptionsPreview["groups"][number]["kind"];
  label: string;
  selection: "SINGLE" | "MULTI";
  required: boolean;
  min: number;
  max: number;
  values: DraftValue[];
};

const amountOf = (value: DraftValue) => {
  const parsed = Number(value.delta.replace(",", "."));
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

function formatMoney(minor: number, scale: number) {
  const digits = String(Math.abs(minor)).padStart(scale + 1, "0");
  const text = scale === 0 ? digits : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`;
  return (minor < 0 ? "-" : "") + (text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text);
}

export function ProductOptionsReviewCard({ preview }: { preview: AiOptionsPreview }) {
  const queryClient = useQueryClient();
  const [groups, setGroups] = useState<DraftGroup[]>(() =>
    preview.groups.map((group) => ({
      ...(group.id ? { id: group.id } : {}),
      kind: group.kind,
      label: group.label,
      selection: group.selection,
      required: group.required,
      min: group.min,
      max: group.max,
      values: group.values.map((value) => ({
        ...(value.id ? { id: value.id } : {}),
        label: value.label,
        delta: value.deltaMinor === null ? "" : formatMoney(value.deltaMinor, preview.basePrice.scale),
        available: value.available,
        ...(value.colorHex ? { colorHex: value.colorHex } : {}),
      })),
    })),
  );
  const [status, setStatus] = useState(preview.status);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<DraftGroup[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setStatus(preview.status);
  }, [preview.status]);

  const readOnly = preview.mode === "READ" || status !== "PENDING";
  const problems = useMemo(() => {
    if (readOnly) return [];
    const found: string[] = [];
    if (!groups.length) found.push("أضف مجموعة خيارات واحدة على الأقل.");
    for (const group of groups) {
      if (!group.label.trim()) found.push("كل مجموعة تحتاج اسمًا.");
      if (!group.values.length) found.push(`«${group.label || "مجموعة"}» بلا قيم.`);
      for (const value of group.values) {
        if (!value.label.trim()) found.push(`في «${group.label}» قيمة بلا اسم.`);
        const amount = amountOf(value);
        if (amount === null) found.push(`سعر «${value.label || "قيمة"}» غير مكتمل؛ اكتب مبلغًا أو 0.`);
      }
      const labels = group.values.map((value) => value.label.trim());
      if (new Set(labels).size !== labels.length) found.push(`في «${group.label}» قيمتان بالاسم نفسه.`);
    }
    return [...new Set(found)];
  }, [groups, readOnly]);

  const baseMinor = preview.basePrice.minor;
  const scale = preview.basePrice.scale;

  const editGroup = (index: number, change: Partial<DraftGroup>) =>
    setGroups((current) => current.map((group, position) => (position === index ? { ...group, ...change } : group)));
  const editValue = (groupIndex: number, valueIndex: number, change: Partial<DraftValue>) =>
    setGroups((current) =>
      current.map((group, position) => {
        if (position !== groupIndex) return group;
        const values = group.values.map((value, valuePosition) => (valuePosition === valueIndex ? { ...value, ...change } : value));
        return { ...group, values };
      }),
    );
  const moveValue = (groupIndex: number, valueIndex: number, direction: -1 | 1) =>
    setGroups((current) =>
      current.map((group, position) => {
        if (position !== groupIndex) return group;
        const target = valueIndex + direction;
        if (target < 0 || target >= group.values.length) return group;
        const values = [...group.values];
        [values[valueIndex], values[target]] = [values[target], values[valueIndex]];
        return { ...group, values };
      }),
    );
  const addValue = (groupIndex: number) =>
    setGroups((current) =>
      current.map((group, position) =>
        position === groupIndex ? { ...group, values: [...group.values, { label: "", delta: "0", available: true }] } : group,
      ),
    );
  const removeValue = (groupIndex: number, valueIndex: number) =>
    setGroups((current) =>
      current.map((group, position) =>
        position === groupIndex ? { ...group, values: group.values.filter((_, index) => index !== valueIndex) } : group,
      ),
    );
  const addGroup = () =>
    setGroups((current) => [
      ...current,
      // A new group is the seller's own: they name it in the field, the engine needs no new kind.
      { kind: "CUSTOM", label: "", selection: "SINGLE", required: true, min: 1, max: 1, values: [{ label: "", delta: "0", available: true }] },
    ]);

  const save = async () => {
    if (problems.length) return;
    setSaving(true);
    setError("");
    const body = {
      groups: groups.map((group) => ({
        ...(group.id ? { id: group.id } : {}),
        kind: group.kind,
        label: group.label.trim(),
        selection: group.selection,
        required: group.selection === "SINGLE" ? group.required : group.min >= 1,
        min: group.selection === "SINGLE" ? (group.required ? 1 : 0) : group.min,
        max: group.selection === "SINGLE" ? 1 : Math.max(group.min, Math.min(group.max || group.values.length, group.values.length)),
        values: group.values.map((value) => ({
          ...(value.id ? { id: value.id } : {}),
          label: value.label.trim(),
          deltaMinor: Math.round((amountOf(value) ?? 0) * 10 ** scale),
          available: value.available,
          ...(value.colorHex ? { colorHex: value.colorHex } : {}),
        })),
      })),
    };
    try {
      const response = await fetch(`/api/ai/options-previews/${encodeURIComponent(preview.previewId)}`, {
        method: "PUT",
        credentials: "include",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = (await response.json().catch(() => ({}))) as {
        status?: AiOptionsPreview["status"];
        options?: { groups: AiOptionsPreview["groups"] };
        message?: string;
      };
      if (!response.ok) {
        setError(payload?.message ?? "رفض الخادم هذه الخيارات. صحّحها وحاول مرة أخرى.");
        return;
      }
      setStatus(payload.status ?? "CONFIRMED");
      if (payload.options)
        setSaved(
          payload.options.groups.map((group) => ({
            ...group,
            values: group.values.map((value) => ({
              ...value,
              delta: value.deltaMinor === null ? "" : formatMoney(value.deltaMinor, preview.basePrice.scale),
            })),
          })),
        );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: getGetListingsQueryKey(OWN_LISTINGS) }),
        queryClient.invalidateQueries({
          predicate: (query) => query.queryKey.some((part) => typeof part === "string" && part.includes("/api/listings")),
        }),
      ]);
    } catch {
      setError("تعذر الوصول إلى الخادم. لم تُحفظ الخيارات؛ تحقق من الاتصال وحاول مرة أخرى.");
    } finally {
      setSaving(false);
    }
  };

  const shown: DraftGroup[] = saved ?? groups;

  return (
    <section
      className="ai-surface my-3 w-full max-w-xl overflow-hidden rounded-xl border border-primary/30 bg-primary-soft/20 p-3 sm:p-4"
      aria-label={`خيارات ${preview.listingTitle}`}
      data-testid={`product-options-card-${preview.previewId}`}
      dir="auto"
    >
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="min-w-0 break-words font-semibold">{preview.listingTitle}</h3>
        <span className="text-xs text-muted-foreground">خيارات المنتج</span>
      </header>
      <p className="mt-1 text-xs text-muted-foreground" data-testid="options-base-price">
        سعر الإعلان {formatMoney(baseMinor, scale)} {preview.basePrice.currency} — كل فرق يُضاف إليه، والسعر النهائي يحسبه الخادم.
      </p>
      {preview.ask && status === "PENDING" && (
        <p className="mt-2 rounded-lg bg-background p-2 text-sm" role="status" data-testid="options-ask">
          {preview.ask}
        </p>
      )}

      <div className="mt-3 space-y-3">
        {shown.map((group, groupIndex) => (
          <fieldset key={group.id ?? `group-${groupIndex}`} className="rounded-lg border border-border bg-background p-3">
            <legend className="px-1 text-xs font-semibold text-muted-foreground">{KIND_LABELS[group.kind]}</legend>
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={group.label}
                onChange={(event) => editGroup(groupIndex, { label: event.target.value })}
                disabled={readOnly}
                aria-label={`اسم مجموعة ${groupIndex + 1}`}
                data-testid={`options-group-label-${groupIndex}`}
                className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1.5 text-sm font-semibold"
              />
              <label className="flex items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={group.required}
                  disabled={readOnly}
                  onChange={(event) => editGroup(groupIndex, { required: event.target.checked, min: event.target.checked ? 1 : 0 })}
                />
                إلزامي
              </label>
              <label className="flex items-center gap-1 text-xs">
                <input
                  type="checkbox"
                  checked={group.selection === "MULTI"}
                  disabled={readOnly}
                  onChange={(event) =>
                    editGroup(groupIndex, {
                      selection: event.target.checked ? "MULTI" : "SINGLE",
                      max: event.target.checked ? Math.max(2, group.values.length) : 1,
                      min: event.target.checked ? group.min : group.required ? 1 : 0,
                    })
                  }
                />
                اختيار متعدد
              </label>
              {group.selection === "MULTI" && (
                <label className="flex items-center gap-1 text-xs">
                  حتى
                  <input
                    type="number"
                    min={1}
                    max={24}
                    value={group.max}
                    disabled={readOnly}
                    onChange={(event) => editGroup(groupIndex, { max: Math.max(1, Math.min(24, Number(event.target.value) || 1)) })}
                    aria-label={`الحد الأقصى لاختيارات ${group.label}`}
                    className="num w-14 rounded border border-border bg-background px-1 py-0.5"
                  />
                </label>
              )}
            </div>

            <ul className="mt-2 space-y-1.5">
              {group.values.map((value, valueIndex) => {
                const amount = amountOf(value);
                const buyerMinor = amount === null ? null : baseMinor + Math.round(amount * 10 ** scale);
                return (
                  <li key={value.id ?? `value-${valueIndex}`} className="flex flex-wrap items-center gap-1.5" data-testid={`options-value-${groupIndex}-${valueIndex}`}>
                    {value.colorHex && (
                      <span aria-hidden className="size-4 shrink-0 rounded-full border border-border" style={{ background: value.colorHex }} />
                    )}
                    <input
                      value={value.label}
                      onChange={(event) => editValue(groupIndex, valueIndex, { label: event.target.value })}
                      disabled={readOnly}
                      aria-label={`اسم القيمة ${valueIndex + 1} في ${group.label}`}
                      placeholder="اسم القيمة"
                      data-testid={`options-value-label-${groupIndex}-${valueIndex}`}
                      className="min-w-0 flex-1 rounded-md border border-border bg-background px-2 py-1 text-sm"
                    />
                    <label className="flex items-center gap-1 text-xs text-muted-foreground">
                      +
                      <input
                        inputMode="decimal"
                        value={value.delta}
                        onChange={(event) => editValue(groupIndex, valueIndex, { delta: event.target.value })}
                        disabled={readOnly}
                        aria-label={`فرق سعر ${value.label || valueIndex + 1}`}
                        data-testid={`options-value-delta-${groupIndex}-${valueIndex}`}
                        className="num w-16 rounded-md border border-border bg-background px-1.5 py-1 text-sm"
                      />
                      {preview.basePrice.currency}
                    </label>
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => editValue(groupIndex, valueIndex, { available: !value.available })}
                      aria-pressed={value.available}
                      aria-label={value.available ? `${value.label} متاح` : `${value.label} غير متاح`}
                      data-testid={`options-value-available-${groupIndex}-${valueIndex}`}
                      className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${value.available ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground line-through"}`}
                    >
                      {value.available ? "متاح" : "غير متاح"}
                    </button>
                    {!readOnly && (
                      <span className="flex items-center gap-0.5">
                        <button type="button" onClick={() => moveValue(groupIndex, valueIndex, -1)} aria-label={`أعلى ${value.label}`} className="rounded p-1 hover:bg-muted">
                          <ArrowUp size={13} aria-hidden />
                        </button>
                        <button type="button" onClick={() => moveValue(groupIndex, valueIndex, 1)} aria-label={`أسفل ${value.label}`} className="rounded p-1 hover:bg-muted">
                          <ArrowDown size={13} aria-hidden />
                        </button>
                        <button type="button" onClick={() => removeValue(groupIndex, valueIndex)} aria-label={`حذف ${value.label}`} className="rounded p-1 text-destructive hover:bg-destructive/10">
                          <Trash2 size={13} aria-hidden />
                        </button>
                      </span>
                    )}
                    <span className="num w-full text-[11px] text-muted-foreground sm:w-auto" data-testid={`options-buyer-price-${groupIndex}-${valueIndex}`}>
                      {buyerMinor === null ? "أدخل السعر" : `سعر المشتري ${formatMoney(buyerMinor, scale)} ${preview.basePrice.currency}`}
                    </span>
                  </li>
                );
              })}
            </ul>
            {!readOnly && (
              <button type="button" onClick={() => addValue(groupIndex)} className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-primary">
                <Plus size={13} aria-hidden /> إضافة قيمة
              </button>
            )}
          </fieldset>
        ))}
      </div>

      {!readOnly && (
        <button type="button" onClick={addGroup} className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-primary" data-testid="options-add-group">
          <Plus size={13} aria-hidden /> إضافة مجموعة
        </button>
      )}

      {error && (
        <p role="alert" className="mt-3 text-sm text-destructive" data-testid="options-error">
          {error}
        </p>
      )}
      {!readOnly && problems.length > 0 && (
        <ul className="mt-3 space-y-0.5 text-xs text-muted-foreground" data-testid="options-problems">
          {problems.slice(0, 4).map((problem) => (
            <li key={problem}>• {problem}</li>
          ))}
        </ul>
      )}

      {status === "PENDING" && preview.mode === "REVIEW" && <PendingNotice>مسودة فقط — لا يتغير المنتج قبل حفظك.</PendingNotice>}

      {!readOnly ? (
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            size="sm"
            loading={saving}
            disabled={saving || problems.length > 0}
            onClick={() => void save()}
            data-testid={`options-save-${preview.previewId}`}
          >
            حفظ الخيارات
          </Button>
        </div>
      ) : (
        <p role="status" className="mt-3 text-sm font-medium" data-testid={`options-status-${preview.previewId}`}>
          {status === "CONFIRMED" ? (preview.mode === "READ" ? "هذه الخيارات المحفوظة الآن." : STATUS_LABEL.CONFIRMED) : STATUS_LABEL[status]}
        </p>
      )}
    </section>
  );
}
