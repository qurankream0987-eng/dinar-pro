/**
 * PDF catalog import in the conversation, product-card first: every product read from the PDF is
 * shown as the marketplace product card (OfferCard, the same card buyers see), with its review
 * controls under it. The card always shows the server's import (by id from the block) and sends
 * one event at a time with the shown revision; a stale tap reloads instead of overwriting.
 *
 * Nothing is published before the merchant confirms «انشر». Then the server publishes through the
 * one listing authority; a product is shown as live only when the server reports it PUBLISHED, and
 * its card is then the real listing read back from the catalog (never the preview).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, FileText, Pencil, RotateCcw, Trash2, X } from "lucide-react";
import { getGetListingQueryKey, useGetListing, useGetMarketplaceCategories } from "@workspace/api-client-react";
import {
  CATALOG_IMPORT_DESCRIPTION_MIN,
  CATALOG_IMPORT_FULFILMENT,
  CatalogImportView,
  type CatalogImportItemView,
  type CatalogImportOptionGroup,
  type CatalogImportReport,
} from "@workspace/api-zod/catalog-import";
import { OfferCard } from "@/features/OfferCard";
import { fulfilment, type Offer } from "@/lib/marketplace";
import { Button } from "@/ui/Button";
import { PhotoBar } from "./PhotoBar";
import { cn } from "@/lib/utils";
import {
  BLOCKER_TEXT,
  NOTE_TEXT,
  defaultSelection,
  normalizeAmountInput,
  pendingItems,
  previewOffer,
  readyItems,
  reportText,
  savableSelection,
  publishConfirmText,
  tradeText,
  UPDATE_PROBLEM,
  safeUpdate,
  updateItems,
  updateText,
} from "./catalog-import-model";

type Props = { importId: string; active?: boolean };
type Categories = { id: string; label: string }[];
const fieldClass = "mt-1 w-full rounded-lg border bg-background p-2 text-sm";

export function CatalogImportCard({ importId, active = true }: Props) {
  const [view, setView] = useState<CatalogImportView>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [report, setReport] = useState<CatalogImportReport>();
  const [editing, setEditing] = useState<string>();
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmPublish, setConfirmPublish] = useState<{ itemIds: "ALL_VALID" | string[]; count: number; drafts: number }>();
  const [sharePhone, setSharePhone] = useState(false);
  const inFlight = useRef(false);
  /** Items already offered for selection: an item that becomes ready later (e.g. after the merchant's
   * publication settings) is pre-selected once; one the merchant unticked stays unticked. */
  const offered = useRef(new Set<string>());
  const categoryQuery = useGetMarketplaceCategories();
  const categories: Categories = (categoryQuery.data ?? []).map((category) => ({ id: category.id, label: category.label }));

  const accept = useCallback((incoming: unknown, resetSelection = false) => {
    const parsed = CatalogImportView.safeParse(incoming);
    if (!parsed.success) return false;
    setView((shown) => (shown && shown.id === parsed.data.id && shown.revision > parsed.data.revision ? shown : parsed.data));
    // The merchant's choices survive refreshes; published or removed items drop out of the selection.
    const fresh = [...defaultSelection(parsed.data)].filter((id) => !offered.current.has(id));
    for (const id of defaultSelection(parsed.data)) offered.current.add(id);
    setSelected((current) =>
      resetSelection
        ? defaultSelection(parsed.data)
        : new Set([...[...current].filter((id) => parsed.data.items.some((item) => item.id === id && item.state === "PENDING")), ...fresh]),
    );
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

  // Photos read from the file's links arrive while the card is open.
  const waiting = view?.status === "REVIEW" && view.items.some((item) => item.photoPending);
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void load(), 3_000);
    return () => clearInterval(timer);
  }, [load, waiting]);

  const send = useCallback(async (event: Record<string, unknown>) => {
    if (!view || inFlight.current) return false;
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
  // Publication needs a real photo: a product without one in the PDF is kept as a draft instead.
  const withoutPhoto = (ids: string[]) => view.items.filter((item) => ids.includes(item.id) && !item.hasImage).length;
  const published = view.items.filter((item) => item.state === "PUBLISHED").length;
  const open = view.status === "REVIEW" && active;
  const updates = updateItems(view);
  const unclearCurrency = pending.some((item) => item.blockers.includes("CURRENCY_UNCLEAR")) || updates.some((item) => item.update!.problem === "CURRENCY_UNCLEAR");
  const needsSettings = pending.some((item) => item.blockers.some((blocker) => blocker === "CATEGORY_MISSING" || blocker === "AREA_MISSING" || blocker === "FULFILMENT_MISSING"));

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
            {view.pageCount} {/\.(?:xlsx|csv)$/i.test(view.fileName) ? "ورقة" : view.pageCount === 1 ? "صفحة" : "صفحات"} · {updates.length > 0 && <>{updates.length} تحديث · </>}{pending.length} بانتظار المراجعة · {ready.length} جاهز للنشر · {published} منشور · عملة سوقك {view.marketCurrency}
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

      {updates.length > 0 && (
        <UpdateList items={updates} currency={view.marketCurrency} open={open} busy={busy} onApply={(itemIds) => void send({ type: "APPLY_UPDATES", itemIds })} />
      )}

      {open && view.photos && <PhotoBar view={view} onView={accept} />}

      {open && pending.length > 0 && (
        <PublicationSettings
          key={view.id}
          categories={categories}
          initial={pending.find((item) => item.category || item.area || item.fulfilmentType)}
          highlight={needsSettings}
          busy={busy}
          onApply={(defaults) => send({ type: "SET_DEFAULTS", defaults })}
        />
      )}

      {view.items.length > updates.length && <ol className="grid grid-cols-1 gap-3 p-3 sm:grid-cols-2" aria-label="المنتجات من الملف">
        {view.items.filter((item) => !item.update).map((item) => (
          <li
            key={item.id}
            className={cn("min-w-0 rounded-2xl border p-2", item.state === "REMOVED" && "opacity-60", editing === item.id && "sm:col-span-2")}
            data-testid="catalog-import-item"
            data-item-id={item.id}
            data-state={item.state}
          >
            {editing === item.id ? (
              <ItemEditor
                item={item}
                currency={view.marketCurrency}
                categories={categories}
                busy={busy}
                onCancel={() => setEditing(undefined)}
                onSave={async (patch) => {
                  if (await send({ type: "EDIT", itemId: item.id, patch })) setEditing(undefined);
                }}
              />
            ) : (
              <ItemTile
                item={item}
                importId={view.id}
                fileName={view.fileName}
                currency={view.marketCurrency}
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
                onRetailOnly={() => void send({ type: "EDIT", itemId: item.id, patch: { withoutWholesale: true } })}
                onRestore={() => void send({ type: "RESTORE", itemId: item.id })}
              />
            )}
          </li>
        ))}
      </ol>}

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
          {confirmPublish ? (
            <span className="flex w-full flex-wrap items-center gap-2" role="group" aria-label="تأكيد النشر" data-testid="catalog-import-publish-confirm-group">
              <span className="text-sm">
                {publishConfirmText(confirmPublish.count, confirmPublish.drafts)}
              </span>
              <label className="flex w-full items-center gap-2 text-sm">
                <input type="checkbox" checked={sharePhone} onChange={(event) => setSharePhone(event.target.checked)} data-testid="catalog-import-share-phone" />
                أوافق على إظهار رقم هاتفي للمشترين على هذه المنتجات
              </label>
              <Button
                size="sm"
                disabled={busy || !sharePhone}
                data-testid="catalog-import-publish-confirm"
                onClick={() => void send({ type: "APPROVE", itemIds: confirmPublish.itemIds, sharePhone: true }).then(() => setConfirmPublish(undefined))}
              >
                نعم، انشر
              </Button>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => setConfirmPublish(undefined)}>
                تراجع
              </Button>
            </span>
          ) : pending.length > 0 && (
            <>
              <Button size="sm" disabled={busy || waiting || chosen.length === 0} onClick={() => setConfirmPublish({ itemIds: chosen, count: chosen.length, drafts: withoutPhoto(chosen) })} data-testid="catalog-import-publish-selected">
                انشر المختار ({chosen.length})
              </Button>
              {/* «Publish all» never includes a likely duplicate (the server skips it); the count says so. */}
              <Button size="sm" variant="secondary" disabled={busy || waiting || allValid.length === 0} onClick={() => setConfirmPublish({ itemIds: "ALL_VALID", count: allValid.length, drafts: withoutPhoto(allValid.map((item) => item.id)) })} data-testid="catalog-import-publish-all">
                انشر كل الجاهز ({allValid.length})
              </Button>
            </>
          )}
          {!confirmPublish &&
            (confirmDiscard ? (
              <span className="flex flex-wrap items-center gap-2" role="group" aria-label="تأكيد إلغاء الاستيراد">
                <span className="text-xs">يُحذف الملف وكل ما لم يُنشر. متأكد؟</span>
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
            ))}
          {pending.length > 0 && <p className="w-full text-xs text-muted-foreground">
            لا يُنشر أي منتج قبل موافقتك. ما تنشره يظهر في متجرك وفي البحث والشراء مثل أي منتج لديك، وتعدّله لاحقًا من «عروضي». «انشر كل الجاهز» لا يشمل ما يشبه منتجًا لديك؛ اختره بنفسك إن كان منتجًا آخر.
          </p>}
        </footer>
      )}
    </section>
  );
}

/** Existing products this file changes: before and after on one line each, then one tap for all of them. */
function UpdateList(props: { items: CatalogImportItemView[]; currency: string; open: boolean; busy: boolean; onApply: (itemIds: "ALL" | string[]) => void }) {
  const [more, setMore] = useState(false);
  const ready = props.items.filter(safeUpdate);
  // What needs a look comes first; the rest folds after the first few.
  const sorted = [...props.items].sort((a, b) => Number(safeUpdate(a)) - Number(safeUpdate(b)));
  const shown = more ? sorted : sorted.slice(0, 8);
  return (
    <section className="space-y-2 border-b p-3" aria-label="تحديث منتجاتك" data-testid="catalog-import-updates">
      <h4 className="text-sm font-bold">تحديث منتجاتك</h4>
      <ul className="divide-y text-sm">
        {shown.map((item) => {
          const update = item.update!;
          const done = item.state === "UPDATED";
          return (
            <li key={item.id} className="flex flex-wrap items-center gap-2 py-2" data-testid="catalog-import-update" data-state={item.state}>
              <span className="min-w-0 flex-1">
                <b className="block break-words">{update.title}</b>
                <span className="block break-words text-xs text-muted-foreground">{updateText(update, props.currency)}</span>
                {!done && (update.problem || update.large) && (
                  <span className="block text-xs text-amber-800 dark:text-amber-200">{update.problem ? UPDATE_PROBLEM[update.problem] : "السعر يتغير بأكثر من النصف. هل هو صحيح؟"}</span>
                )}
              </span>
              {done ? (
                <span className="flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-300"><Check className="h-3 w-3" aria-hidden />حُدّث</span>
              ) : props.open && update.large && !update.problem ? (
                <Button size="sm" variant="secondary" disabled={props.busy} onClick={() => props.onApply([item.id])} data-testid="catalog-import-update-one">نعم، حدّثه</Button>
              ) : null}
            </li>
          );
        })}
      </ul>
      {!more && sorted.length > shown.length && <Button size="sm" variant="ghost" onClick={() => setMore(true)}>اعرض الباقي ({sorted.length - shown.length})</Button>}
      {props.open && ready.length > 0 && (
        <Button size="sm" disabled={props.busy} onClick={() => props.onApply("ALL")} data-testid="catalog-import-update-all">حدّث الكل ({ready.length})</Button>
      )}
    </section>
  );
}

function PublicationSettings(props: {
  categories: Categories;
  initial?: CatalogImportItemView;
  highlight: boolean;
  busy: boolean;
  onApply: (defaults: Record<string, string>) => Promise<boolean>;
}) {
  const [categoryId, setCategoryId] = useState(props.initial?.category?.id ?? "");
  const [area, setArea] = useState(props.initial?.area ?? "");
  const [how, setHow] = useState<string>(props.initial?.fulfilmentType ?? "");
  const defaults: Record<string, string> = {};
  if (categoryId) defaults.categoryId = categoryId;
  if (area.trim()) defaults.area = area.trim();
  if (how) defaults.fulfilmentType = how;
  return (
    <form
      className={cn("grid gap-2 border-b p-3 text-sm sm:grid-cols-4 sm:items-end", props.highlight && "bg-amber-50 dark:bg-amber-950/30")}
      data-testid="catalog-import-settings"
      onSubmit={(event) => {
        event.preventDefault();
        if (Object.keys(defaults).length) void props.onApply(defaults);
      }}
    >
      <p className="text-xs font-semibold sm:col-span-4">بيانات النشر لكل المنتجات (يمكنك تغييرها لمنتج بعينه من «عدّل»):</p>
      <CategorySelect categories={props.categories} value={categoryId} onChange={setCategoryId} testId="catalog-import-settings-category" />
      <label className="block text-xs font-semibold">
        المنطقة
        <input className={fieldClass} dir="auto" value={area} maxLength={100} onChange={(event) => setArea(event.target.value)} data-testid="catalog-import-settings-area" />
      </label>
      <FulfilmentSelect value={how} onChange={setHow} testId="catalog-import-settings-fulfilment" />
      <Button size="sm" type="submit" variant="secondary" disabled={props.busy || !Object.keys(defaults).length} data-testid="catalog-import-settings-apply">
        طبّق على كل المنتجات
      </Button>
    </form>
  );
}

function CategorySelect(props: { categories: Categories; value: string; onChange: (value: string) => void; testId: string }) {
  return (
    <label className="block text-xs font-semibold">
      التصنيف
      <select className={fieldClass} value={props.value} onChange={(event) => props.onChange(event.target.value)} data-testid={props.testId}>
        <option value="">اختر التصنيف</option>
        {props.categories.map((category) => (
          <option key={category.id} value={category.id}>
            {category.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function FulfilmentSelect(props: { value: string; onChange: (value: string) => void; testId: string }) {
  return (
    <label className="block text-xs font-semibold">
      التسليم
      <select className={fieldClass} value={props.value} onChange={(event) => props.onChange(event.target.value)} data-testid={props.testId}>
        <option value="">اختر طريقة التسليم</option>
        {CATALOG_IMPORT_FULFILMENT.map((type) => (
          <option key={type} value={type}>
            {fulfilment(type).label}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A published product: the real listing read back from the catalog, in the buyers' product card. */
function LiveProductCard({ listingId }: { listingId: string }) {
  const listing = useGetListing(listingId, { query: { queryKey: getGetListingQueryKey(listingId), enabled: Boolean(listingId) } });
  if (!listing.data) return <div className="ai-result-card h-40 animate-pulse rounded-2xl bg-muted" aria-busy="true" />;
  return <OfferCard offer={listing.data as Offer} conversational />;
}

function ItemTile(props: {
  item: CatalogImportItemView;
  importId: string;
  fileName: string;
  currency: string;
  open: boolean;
  busy: boolean;
  checked: boolean;
  onToggle: (on: boolean) => void;
  onEdit: () => void;
  onRemove: () => void;
  onRetailOnly: () => void;
  onRestore: () => void;
}) {
  const { item, open, busy } = props;
  const pending = item.state === "PENDING";
  const ready = pending && item.blockers.length === 0;
  const live = item.state === "PUBLISHED" && item.listingId;
  return (
    <div className="min-w-0 space-y-2" data-testid={live ? "catalog-import-live" : "catalog-import-preview"}>
      {live ? (
        <LiveProductCard listingId={item.listingId!} />
      ) : (
        <div className="relative">
          {/* Preview only: opens the editor, never a listing page (it is not published). */}
          <OfferCard offer={previewOffer(item, props.importId, props.currency)} conversational onOpen={open && pending ? props.onEdit : () => undefined} />
          <span className="absolute start-2 top-2 rounded-full bg-background/90 px-2 py-0.5 text-[11px] font-semibold shadow">
            {item.state === "SAVED" ? "مسودة — أضف صورة لنشرها" : item.state === "REMOVED" ? "محذوف" : "معاينة — غير منشور"}
          </span>
        </div>
      )}
      <div className="space-y-1 px-1">
        {open && pending && (
          <label className="flex items-center gap-2 text-sm font-semibold">
            <input
              type="checkbox"
              className="h-4 w-4 shrink-0"
              aria-label={`اختر ${item.name}`}
              checked={props.checked}
              disabled={!ready || busy}
              onChange={(event) => props.onToggle(event.target.checked)}
            />
            {ready ? "اختره للنشر" : "يحتاج إكمالًا قبل النشر"}
          </label>
        )}
        {item.options.map((group, index) => (
          <p key={index} className="break-words text-xs" dir="auto">
            <span className="font-semibold">{group.label || group.kind}:</span>{" "}
            {group.values.map((value) => (value.price && value.price.amount ? `${value.label} (${group.kind === "ADDON" || !group.pricedVariants ? "+" : ""}${value.price.amount})` : value.label)).join("، ")}
          </p>
        ))}
        {item.shared && item.state === "PENDING" && <p className="text-[11px] text-muted-foreground" data-testid="catalog-import-shared">الصورة أو الوصف من المنتج نفسه عند مورد آخر بحسب الباركود. تأكد أنه منتجك.</p>}
        {item.trade && <p className="break-words text-xs" data-testid="catalog-import-trade">{tradeText(item.trade)}</p>}
        <p className="text-[11px] text-muted-foreground">
          {/\.(?:xlsx|csv)$/i.test(props.fileName) ? "من الورقة" : "من الصفحة"} {item.source.page}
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
        {open && pending && item.blockers.includes("WHOLESALE_INVALID") && (
          <Button size="sm" variant="secondary" disabled={busy} onClick={props.onRetailOnly} data-testid="catalog-import-retail-only">
            اعتمد سعر القطعة فقط
          </Button>
        )}
        {item.duplicate && pending && (
          <p className="text-[11px] text-amber-800 dark:text-amber-200" data-testid="catalog-import-duplicate">
            {item.duplicate.kind === "EXISTING" ? `يشبه منتجًا لديك: «${item.duplicate.title}». لن أدمجهما؛ انشره فقط إن كان منتجًا آخر.` : "مكرر في الملف نفسه. لن أدمجهما؛ احذف أحدهما إن كانا المنتج نفسه."}
          </p>
        )}
        {live && (
          <p className="flex items-center gap-1 text-xs text-emerald-700 dark:text-emerald-300" data-testid="catalog-import-published">
            <Check className="h-3 w-3" aria-hidden /> منشور في متجرك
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

type EditableGroup = { group: CatalogImportOptionGroup; values: { label: string; amount: string; hadPrice: boolean }[] };

function ItemEditor(props: {
  item: CatalogImportItemView;
  currency: string;
  categories: Categories;
  busy: boolean;
  onCancel: () => void;
  onSave: (patch: Record<string, unknown>) => void;
}) {
  const { item } = props;
  const [name, setName] = useState(item.name);
  const [description, setDescription] = useState(item.description ?? "");
  const [amount, setAmount] = useState(item.price?.amount ?? "");
  const [categoryId, setCategoryId] = useState(item.category?.id ?? "");
  const [area, setArea] = useState(item.area ?? "");
  const [how, setHow] = useState<string>(item.fulfilmentType ?? "");
  const [removeImage, setRemoveImage] = useState(false);
  const [groups, setGroups] = useState<EditableGroup[]>(() =>
    item.options.map((group) => ({ group, values: group.values.map((value) => ({ label: value.label, amount: value.price?.amount ?? "", hadPrice: Boolean(value.price) })) })),
  );
  const [invalid, setInvalid] = useState("");
  const optionsChanged = () =>
    groups.length !== item.options.length ||
    groups.some(({ group, values }, index) => {
      const original = item.options[index]!;
      return group !== original || values.length !== original.values.length || values.some((value, i) => value.label !== original.values[i]!.label || value.amount !== (original.values[i]!.price?.amount ?? ""));
    });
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
    if (categoryId && categoryId !== item.category?.id) patch.categoryId = categoryId;
    if (area.trim() && area.trim() !== (item.area ?? "")) patch.area = area.trim();
    if (how && how !== item.fulfilmentType) patch.fulfilmentType = how;
    if (removeImage) patch.removeImage = true;
    if (optionsChanged()) {
      const options: CatalogImportOptionGroup[] = [];
      for (const { group, values } of groups) {
        const kept = values.filter((value) => value.label.trim());
        if (!kept.length) continue;
        const mapped = [];
        for (const value of kept) {
          if (!value.amount.trim()) {
            mapped.push({ label: value.label.trim().slice(0, 60) });
            continue;
          }
          const normalized = normalizeAmountInput(value.amount);
          if (!normalized) return setInvalid(`اكتب سعر «${value.label}» رقمًا، مثل 0.500`);
          mapped.push({ label: value.label.trim().slice(0, 60), price: { raw: value.amount.trim(), amount: normalized, currency: props.currency } });
        }
        options.push({ ...group, values: mapped });
      }
      patch.options = options;
    }
    if (!Object.keys(patch).length) return props.onCancel();
    if (description.trim() && description.trim().length < CATALOG_IMPORT_DESCRIPTION_MIN) return setInvalid(`اكتب وصفًا من ${CATALOG_IMPORT_DESCRIPTION_MIN} أحرف على الأقل.`);
    setInvalid("");
    props.onSave(patch);
  };
  const updateValue = (groupIndex: number, valueIndex: number, change: Partial<{ label: string; amount: string }>) =>
    setGroups((current) => current.map((entry, gi) => (gi !== groupIndex ? entry : { ...entry, values: entry.values.map((value, vi) => (vi === valueIndex ? { ...value, ...change } : value)) })));
  return (
    <form
      className="space-y-2 p-1"
      data-testid="catalog-import-editor"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <label className="block text-xs font-semibold">
        الاسم
        <input className={fieldClass} dir="auto" value={name} maxLength={120} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="block text-xs font-semibold">
        الوصف
        <textarea className={fieldClass} dir="auto" rows={2} value={description} maxLength={2000} onChange={(event) => setDescription(event.target.value)} data-testid="catalog-import-editor-description" />
      </label>
      <label className="block text-xs font-semibold">
        السعر ({props.currency})
        <input className={fieldClass} inputMode="decimal" dir="ltr" value={amount} onChange={(event) => setAmount(event.target.value)} />
      </label>
      {item.price?.raw && <p className="text-[11px] text-muted-foreground">في الملف: «{item.price.raw}»</p>}
      <div className="grid gap-2 sm:grid-cols-3">
        <CategorySelect categories={props.categories} value={categoryId} onChange={setCategoryId} testId="catalog-import-editor-category" />
        <label className="block text-xs font-semibold">
          المنطقة
          <input className={fieldClass} dir="auto" value={area} maxLength={100} onChange={(event) => setArea(event.target.value)} />
        </label>
        <FulfilmentSelect value={how} onChange={setHow} testId="catalog-import-editor-fulfilment" />
      </div>
      {groups.map(({ group, values }, groupIndex) => (
        <fieldset key={groupIndex} className="space-y-1 rounded-xl border p-2" data-testid="catalog-import-editor-options">
          <legend className="px-1 text-xs font-semibold">
            خيار: {group.label || group.kind} {group.pricedVariants ? "(سعر كل خيار)" : "(زيادة على السعر)"}
          </legend>
          {values.map((value, valueIndex) => (
            <div key={valueIndex} className="flex items-center gap-2">
              <input className="min-w-0 flex-1 rounded-lg border bg-background p-1.5 text-sm" dir="auto" aria-label="اسم الخيار" value={value.label} maxLength={60} onChange={(event) => updateValue(groupIndex, valueIndex, { label: event.target.value })} />
              <input className="w-24 rounded-lg border bg-background p-1.5 text-sm" dir="ltr" inputMode="decimal" aria-label={`سعر ${value.label}`} value={value.amount} onChange={(event) => updateValue(groupIndex, valueIndex, { amount: event.target.value })} />
              <Button size="sm" variant="ghost" type="button" aria-label={`احذف ${value.label}`} icon={<X className="h-3 w-3" />} onClick={() => setGroups((current) => current.map((entry, gi) => (gi !== groupIndex ? entry : { ...entry, values: entry.values.filter((_, vi) => vi !== valueIndex) })))} />
            </div>
          ))}
          <Button size="sm" variant="ghost" type="button" onClick={() => setGroups((current) => current.filter((_, gi) => gi !== groupIndex))}>
            احذف هذا الخيار كله
          </Button>
        </fieldset>
      ))}
      {item.hasImage && (
        <label className="flex items-center gap-2 text-xs">
          <input type="checkbox" checked={removeImage} onChange={(event) => setRemoveImage(event.target.checked)} />
          لا تستخدم هذه الصورة لهذا المنتج (أضف صورته لاحقًا من صفحة المنتج)
        </label>
      )}
      {invalid && <p role="alert" className="text-xs text-destructive">{invalid}</p>}
      <div className="flex gap-2">
        <Button size="sm" type="submit" disabled={props.busy} data-testid="catalog-import-editor-save">
          احفظ التعديل
        </Button>
        <Button size="sm" variant="ghost" type="button" icon={<X className="h-3 w-3" />} onClick={props.onCancel}>
          إلغاء
        </Button>
      </div>
    </form>
  );
}
