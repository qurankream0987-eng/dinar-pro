/**
 * PDF catalog import card in the conversation. It always shows the server's import (by id from the
 * block) and sends one event at a time with the shown revision; a stale tap reloads the import
 * instead of overwriting it. Nothing is saved before the merchant presses a save button, and the
 * saved products are drafts (never published from here).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, FileText, Pencil, RotateCcw, Trash2, X } from "lucide-react";
import { CatalogImportView, type CatalogImportItemView, type CatalogImportReport } from "@workspace/api-zod/catalog-import";
import { Button } from "@/ui/Button";
import { cn } from "@/lib/utils";
import { BLOCKER_TEXT, NOTE_TEXT, defaultSelection, normalizeAmountInput, pendingItems, priceText, readyItems, reportText, savableSelection } from "./catalog-import-model";

type Props = { importId: string; active?: boolean };

export function CatalogImportCard({ importId, active = true }: Props) {
  const [view, setView] = useState<CatalogImportView>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<CatalogImportReport>();
  const [editing, setEditing] = useState<string>();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const inFlight = useRef(false);

  const accept = useCallback((incoming: unknown, resetSelection = false) => {
    const parsed = CatalogImportView.safeParse(incoming);
    if (!parsed.success) return false;
    setView((shown) => (shown && shown.id === parsed.data.id && shown.revision > parsed.data.revision ? shown : parsed.data));
    // The merchant's choices survive refreshes; saved or removed items drop out of the selection.
    setSelected((current) => (resetSelection ? defaultSelection(parsed.data) : new Set([...current].filter((id) => parsed.data.items.some((item) => item.id === id && item.state === "PENDING")))));
    return true;
  }, []);

  const load = useCallback(async (resetSelection = false) => {
    try {
      const response = await fetch(`/api/catalog-imports/${encodeURIComponent(importId)}`, { credentials: "include" });
      const body = await response.json().catch(() => ({}));
      if (!response.ok || !accept(body, resetSelection)) setError(body?.error ?? "تعذر عرض قائمة المنتجات من الملف.");
    } catch {
      setError("تعذر الاتصال الآن. حاول مرة أخرى.");
    }
  }, [accept, importId]);

  useEffect(() => {
    void load(true);
  }, [load]);

  const send = useCallback(async (event: Record<string, unknown>) => {
    if (!view || inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await fetch(`/api/catalog-imports/${encodeURIComponent(view.id)}/events`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ revision: view.revision, ...event }),
      });
      const body = await response.json().catch(() => ({}));
      if (response.ok) {
        accept(body.view);
        if (body.report) setReport(body.report);
        return true;
      }
      setError(body?.error ?? "تعذر تنفيذ الطلب الآن.");
      if (body?.code === "CATALOG_IMPORT_STALE") await load();
      return false;
    } catch {
      setError("تعذر الاتصال الآن. حاول مرة أخرى.");
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }, [accept, load, view]);

  if (!view)
    return (
      <section className="my-3 rounded-2xl border bg-card p-4 text-sm" aria-busy={error ? undefined : "true"} data-testid="catalog-import-card">
        {error ? <p role="alert">{error}</p> : <p>أجهّز المنتجات من الملف…</p>}
      </section>
    );

  const pending = pendingItems(view);
  const ready = readyItems(view);
  const chosen = savableSelection(view, selected);
  const allValid = ready.filter((item) => !item.duplicate);
  const open = view.status === "REVIEW" && active;
  const unclearCurrency = pending.some((item) => item.blockers.includes("CURRENCY_UNCLEAR"));

  return (
    <section
      dir="rtl"
      className="my-3 w-full max-w-full overflow-hidden rounded-2xl border bg-card"
      aria-busy={busy ? "true" : undefined}
      data-testid="catalog-import-card"
      data-revision={view.revision}
    >
      <header className="flex flex-wrap items-center gap-2 border-b p-3">
        <FileText className="h-5 w-5 shrink-0 text-primary" aria-hidden />
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-bold" title={view.fileName}>{view.fileName}</h3>
          <p className="text-xs text-muted-foreground">
            {view.pageCount} {view.pageCount === 1 ? "صفحة" : "صفحات"} · {pending.length} بانتظار المراجعة · {ready.length} جاهز · عملة سوقك {view.marketCurrency}
          </p>
        </div>
        {view.status !== "REVIEW" && (
          <span className="rounded-full bg-muted px-2 py-1 text-xs" data-testid="catalog-import-status">
            {view.status === "SAVED" ? "اكتملت المراجعة" : view.notes.some((note) => note.code === "EXPIRED") ? "انتهت مدة المراجعة" : "أُلغي الاستيراد"}
          </span>
        )}
      </header>

      {view.notes.length > 0 && (
        <ul className="space-y-1 border-b bg-muted/40 p-3 text-xs">
          {view.notes.map((note, index) => (
            <li key={index}>{NOTE_TEXT[note.code]?.(note) ?? note.code}</li>
          ))}
        </ul>
      )}

      {open && unclearCurrency && (
        <div className="flex flex-wrap items-center gap-2 border-b p-3 text-sm" data-testid="catalog-import-currency">
          <span>بعض الأسعار بلا عملة محددة. هل هي بعملة سوقك؟</span>
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void send({ type: "SET_CURRENCY", currency: view.marketCurrency })}>
            نعم، {view.marketCurrency}
          </Button>
        </div>
      )}

      <ol className="divide-y">
        {view.items.map((item) => (
          <li key={item.id} className={cn("p-3", item.state === "REMOVED" && "opacity-60")} data-testid="catalog-import-item" data-item-id={item.id} data-state={item.state}>
            {editing === item.id ? (
              <ItemEditor
                item={item}
                currency={view.marketCurrency}
                busy={busy}
                onCancel={() => setEditing(undefined)}
                onSave={async (patch) => {
                  if (await send({ type: "EDIT", itemId: item.id, patch })) setEditing(undefined);
                }}
              />
            ) : (
              <ItemRow
                item={item}
                importId={view.id}
                open={open}
                busy={busy}
                checked={chosen.includes(item.id)}
                onToggle={(on) =>
                  setSelected((current) => {
                    const next = new Set(current);
                    if (on) next.add(item.id);
                    else next.delete(item.id);
                    return next;
                  })
                }
                onEdit={() => setEditing(item.id)}
                onRemove={() => void send({ type: "REMOVE", itemId: item.id })}
                onRestore={() => void send({ type: "RESTORE", itemId: item.id })}
              />
            )}
          </li>
        ))}
      </ol>

      {error && (
        <p role="alert" className="border-t p-3 text-sm text-destructive">
          {error}
        </p>
      )}
      {report && (
        <p role="status" className="border-t bg-muted/40 p-3 text-sm" data-testid="catalog-import-report">
          {reportText(report)}
        </p>
      )}

      {open && (
        <footer className="flex flex-wrap gap-2 border-t p-3">
          <Button size="sm" disabled={busy || chosen.length === 0} onClick={() => void send({ type: "APPROVE", itemIds: chosen })} data-testid="catalog-import-save-selected">
            احفظ المختار ({chosen.length})
          </Button>
          {/* «Save all» never includes a likely duplicate (the server skips it); the count says so. */}
          <Button size="sm" variant="secondary" disabled={busy || allValid.length === 0} onClick={() => void send({ type: "APPROVE", itemIds: "ALL_VALID" })} data-testid="catalog-import-save-all">
            احفظ كل الصالح ({allValid.length})
          </Button>
          {confirmDiscard ? (
            <span className="flex flex-wrap items-center gap-2" role="group" aria-label="تأكيد إلغاء الاستيراد">
              <span className="text-xs">يُحذف الملف وكل ما لم يُحفظ. متأكد؟</span>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void send({ type: "DISCARD" }).then(() => setConfirmDiscard(false))} data-testid="catalog-import-discard-confirm">
                نعم، ألغِ
              </Button>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirmDiscard(false)}>
                تراجع
              </Button>
            </span>
          ) : (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirmDiscard(true)} data-testid="catalog-import-discard">
              ألغِ الاستيراد
            </Button>
          )}
          <p className="w-full text-xs text-muted-foreground">
            المحفوظ يصبح مسودة في «عروضي» ولا يُنشر حتى تكمله وتنشره بنفسك. «احفظ كل الصالح» لا يشمل ما يشبه منتجًا لديك؛ اختره بنفسك إن كان منتجًا آخر.
          </p>
        </footer>
      )}
    </section>
  );
}

function ItemRow(props: {
  item: CatalogImportItemView;
  importId: string;
  open: boolean;
  busy: boolean;
  checked: boolean;
  onToggle: (on: boolean) => void;
  onEdit: () => void;
  onRemove: () => void;
  onRestore: () => void;
}) {
  const { item, open, busy } = props;
  const pending = item.state === "PENDING";
  const ready = pending && item.blockers.length === 0;
  return (
    <div className="flex min-w-0 gap-3">
      {item.hasImage ? (
        <img
          src={`/api/catalog-imports/${encodeURIComponent(props.importId)}/items/${encodeURIComponent(item.id)}/image`}
          alt=""
          loading="lazy"
          className="h-16 w-16 shrink-0 rounded-xl border object-cover"
        />
      ) : null}
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex min-w-0 items-start gap-2">
          {open && pending && (
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 shrink-0"
              aria-label={`اختر ${item.name}`}
              checked={props.checked}
              disabled={!ready || busy}
              onChange={(event) => props.onToggle(event.target.checked)}
            />
          )}
          <p className="min-w-0 flex-1 break-words font-semibold" dir="auto">
            {item.name || "بلا اسم"}
          </p>
          <span className="shrink-0 text-sm font-bold" dir="auto">{priceText(item)}</span>
        </div>
        {item.description && <p className="break-words text-sm text-muted-foreground" dir="auto">{item.description}</p>}
        {item.options.map((group, index) => (
          <p key={index} className="break-words text-xs" dir="auto">
            <span className="font-semibold">{group.label || group.kind}:</span>{" "}
            {group.values.map((value) => (value.price && value.price.amount ? `${value.label} (${group.kind === "ADDON" ? "+" : ""}${value.price.amount})` : value.label)).join("، ")}
          </p>
        ))}
        <p className="text-[11px] text-muted-foreground">
          صفحة {item.source.page}
          {item.section ? ` · ${item.section}` : ""}
          {item.edited ? " · عدّلتَه" : ""}
        </p>
        {pending && item.blockers.length > 0 && (
          <ul className="flex flex-wrap gap-1" aria-label="يحتاج توضيحًا">
            {item.blockers.map((blocker) => (
              <li key={blocker} className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] text-amber-900 dark:bg-amber-900/40 dark:text-amber-100">
                {BLOCKER_TEXT[blocker]}
              </li>
            ))}
          </ul>
        )}
        {item.duplicate && pending && (
          <p className="text-[11px] text-amber-800 dark:text-amber-200" data-testid="catalog-import-duplicate">
            {item.duplicate.kind === "EXISTING" ? `يشبه منتجًا لديك: «${item.duplicate.title}». لن أدمجهما؛ احفظه فقط إن كان منتجًا آخر.` : "مكرر في الملف نفسه. لن أدمجهما؛ احذف أحدهما إن كانا المنتج نفسه."}
          </p>
        )}
        {item.state === "SAVED" && (
          <p className="flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-300">
            <Check className="h-3 w-3" aria-hidden /> حُفظ مسودة
          </p>
        )}
        {open && (
          <div className="flex flex-wrap gap-2 pt-1">
            {pending && (
              <>
                <Button size="sm" variant="ghost" icon={<Pencil className="h-3 w-3" />} disabled={busy} onClick={props.onEdit}>
                  عدّل
                </Button>
                <Button size="sm" variant="ghost" icon={<Trash2 className="h-3 w-3" />} disabled={busy} onClick={props.onRemove}>
                  احذف
                </Button>
              </>
            )}
            {item.state === "REMOVED" && (
              <Button size="sm" variant="ghost" icon={<RotateCcw className="h-3 w-3" />} disabled={busy} onClick={props.onRestore}>
                أرجعه
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ItemEditor(props: {
  item: CatalogImportItemView;
  currency: string;
  busy: boolean;
  onCancel: () => void;
  onSave: (patch: Record<string, unknown>) => void;
}) {
  const { item } = props;
  const [name, setName] = useState(item.name);
  const [description, setDescription] = useState(item.description ?? "");
  const [amount, setAmount] = useState(item.price?.amount ?? "");
  const [invalid, setInvalid] = useState("");
  const save = () => {
    const patch: Record<string, unknown> = {};
    if (!name.trim()) return setInvalid("اكتب اسم المنتج.");
    if (name.trim() !== item.name) patch.name = name.trim();
    if (description.trim() !== (item.description ?? "")) patch.description = description.trim();
    if (amount.trim() !== (item.price?.amount ?? "") || (item.price && item.price.currency !== props.currency && amount.trim())) {
      const normalized = normalizeAmountInput(amount);
      if (!normalized) return setInvalid("اكتب السعر رقمًا، مثل 2.500");
      patch.price = { amount: normalized, currency: props.currency };
    }
    if (!Object.keys(patch).length) return props.onCancel();
    setInvalid("");
    props.onSave(patch);
  };
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <label className="block text-xs font-semibold">
        الاسم
        <input className="mt-1 w-full rounded-lg border bg-background p-2 text-sm" dir="auto" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="block text-xs font-semibold">
        الوصف
        <textarea className="mt-1 w-full rounded-lg border bg-background p-2 text-sm" dir="auto" rows={2} value={description} maxLength={2000} onChange={(event) => setDescription(event.target.value)} />
      </label>
      <label className="block text-xs font-semibold">
        السعر ({props.currency})
        <input className="mt-1 w-full rounded-lg border bg-background p-2 text-sm" inputMode="decimal" dir="ltr" value={amount} onChange={(event) => setAmount(event.target.value)} />
      </label>
      {item.price?.raw && <p className="text-[11px] text-muted-foreground">في الملف: «{item.price.raw}»</p>}
      {invalid && <p role="alert" className="text-xs text-destructive">{invalid}</p>}
      <div className="flex gap-2">
        <Button size="sm" type="submit" disabled={props.busy}>
          احفظ التعديل
        </Button>
        <Button size="sm" variant="ghost" icon={<X className="h-3 w-3" />} onClick={props.onCancel}>
          إلغاء
        </Button>
      </div>
    </form>
  );
}
