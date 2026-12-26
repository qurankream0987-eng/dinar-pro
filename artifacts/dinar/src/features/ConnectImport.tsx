import { useCallback, useEffect, useState } from "react";
import type { CategoryAttributeDefinition } from "@workspace/api-zod/marketplace-schemas";
import { CATALOG_IMPORT_FULFILMENT } from "@workspace/api-zod/catalog-import";
import { api } from "@/account/Account";
import { Button } from "@/ui/Button";
import { fulfilment } from "@/lib/marketplace";
import { uploadListingPhoto } from "./listing-photo-upload";

/**
 * The store's own products, each moved into Jassim by its owner's confirmation. The price comes from
 * the store as the server read it; the photo, stock and location are the owner's. The server repeats
 * every check and refuses a price that changed since this preview.
 */
type Item = { id: string; title: string; status: string };
type Preview = { title: string; price: string | null; currency: string | null; priceMinor: number | null; sourceVersion: number; categoryId: string; canImport: boolean; alreadyImportedListingId: string | null; blockers: { message: string }[]; disclosure: string };
type Category = { id: string; attributes: Record<string, CategoryAttributeDefinition> };

const field = "min-h-11 w-full rounded-lg border bg-background px-3 py-2 text-foreground focus-visible:outline-2 focus-visible:outline-offset-2";
const PAGE = 10;

export function ConnectImport({ partnerId }: { partnerId: string }) {
  const [items, setItems] = useState<Item[]>(), [error, setError] = useState(""), [open, setOpen] = useState(""), [shown, setShown] = useState(PAGE);
  const load = useCallback(() => api(`/connect/partners/${partnerId}/catalog`).then((result) => setItems((result.items as Item[]).filter((item) => item.status === "PUBLISHED"))).catch((cause) => setError(cause.message)), [partnerId]);
  useEffect(() => { void load(); }, [load]);
  return (
    <section className="space-y-3 rounded-2xl border border-border/85 bg-card/95 p-4" aria-label="منتجات متجرك" data-testid="connect-import">
      <h2 className="font-bold">منتجات متجرك</h2>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {!items && !error && <p role="status">جارٍ تحميل المنتجات…</p>}
      {items?.length === 0 && <p>لم أقرأ منتجات من متجرك بعد. أضف مصدر الكتالوج أدناه، وبعد اعتماده زامنه.</p>}
      <ul className="divide-y">
        {items?.slice(0, shown).map((item) => (
          <li key={item.id} className="space-y-2 py-3" data-testid="connect-import-item">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong className="min-w-0 break-words">{item.title}</strong>
              <Button size="sm" variant="secondary" aria-expanded={open === item.id} onClick={() => setOpen(open === item.id ? "" : item.id)} data-testid="connect-import-open">{open === item.id ? "إغلاق" : "بِعه داخل جاسم"}</Button>
            </div>
            {open === item.id && <ImportForm path={`/connect/partners/${partnerId}/offers/${item.id}/import`} />}
          </li>
        ))}
      </ul>
      {items && items.length > shown && <Button variant="secondary" onClick={() => setShown(shown + PAGE)}>المزيد</Button>}
    </section>
  );
}

function ImportForm({ path }: { path: string }) {
  const [preview, setPreview] = useState<Preview>(), [category, setCategory] = useState<Category>();
  const [photo, setPhoto] = useState<File>(), [area, setArea] = useState(""), [city, setCity] = useState("");
  const [how, setHow] = useState(""), [unlimited, setUnlimited] = useState(false), [quantity, setQuantity] = useState("1");
  const [attributes, setAttributes] = useState<Record<string, string>>({}), [sharePhone, setSharePhone] = useState(false);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [done, setDone] = useState("");
  const load = useCallback(async () => {
    const [next, categories] = await Promise.all([api(path) as Promise<Preview>, api("/categories") as Promise<Category[]>]);
    setPreview(next);
    setCategory(categories.find((row) => row.id === next.categoryId));
  }, [path]);
  useEffect(() => { void load().catch((cause) => setError(cause.message)); }, [load]);
  if (!preview) return error ? <p role="alert" className="text-destructive">{error}</p> : <p role="status">جارٍ تجهيز المعاينة…</p>;
  const listingId = done || preview.alreadyImportedListingId;
  if (listingId) return <p role="status" data-testid="connect-import-done">هذا المنتج معروض في جاسم. <a className="font-semibold text-primary underline" href={`/listings/${listingId}`}>افتح الإعلان</a></p>;
  if (!preview.canImport) return <ul className="list-disc ps-5" data-testid="connect-import-blocked">{preview.blockers.map((item) => <li key={item.message}>{item.message}</li>)}</ul>;
  const required = Object.entries(category?.attributes ?? {}).filter(([, spec]) => spec.requiredForPublish);
  const submit = async () => {
    if (busy || !photo) return;
    setBusy(true); setError("");
    try {
      const imageUrl = await uploadListingPhoto(photo);
      const saved = await api(path, "POST", {
        confirm: true, sharePhone: true, imageUrl,
        expectedSourceVersion: preview.sourceVersion, expectedPriceMinor: preview.priceMinor,
        area: area.trim(), ...(city.trim() ? { city: city.trim() } : {}), fulfilmentType: how,
        ...(unlimited ? { inventoryMode: "UNLIMITED" } : { inventoryMode: "LIMITED", availableQuantity: Number(quantity) }),
        ...(required.length ? { attributes: Object.fromEntries(required.map(([key, spec]) => [key, spec.type === "number" ? Number(attributes[key]) : attributes[key] ?? ""])) } : {}),
      });
      setDone(saved.listingId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "تعذر الاستيراد");
      // A price that changed in the store is shown again before a new confirmation.
      await load().catch(() => undefined);
    } finally { setBusy(false); }
  };
  return (
    <form className="space-y-3 rounded-xl border p-3" onSubmit={(event) => { event.preventDefault(); void submit(); }} data-testid="connect-import-form">
      <p>السعر من متجرك: <strong dir="ltr">{preview.price} {preview.currency}</strong></p>
      <p className="text-xs text-muted-foreground">{preview.disclosure}</p>
      <label className="block">صورة المنتج<input required type="file" accept="image/jpeg,image/png,image/webp" className={field} onChange={(event) => setPhoto(event.target.files?.[0])} data-testid="connect-import-photo" /></label>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block">المدينة<input className={field} maxLength={100} value={city} onChange={(event) => setCity(event.target.value)} data-testid="connect-import-city" /></label>
        <label className="block">المنطقة<input required className={field} maxLength={100} value={area} onChange={(event) => setArea(event.target.value)} data-testid="connect-import-area" /></label>
      </div>
      <label className="block">التسليم<select required className={field} value={how} onChange={(event) => setHow(event.target.value)} data-testid="connect-import-fulfilment"><option value="">اختر طريقة التسليم</option>{CATALOG_IMPORT_FULFILMENT.map((type) => <option key={type} value={type}>{fulfilment(type).label}</option>)}</select></label>
      <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={unlimited} onChange={(event) => setUnlimited(event.target.checked)} />الكمية غير محدودة</label>
      {!unlimited && <label className="block">الكمية لديك<input required type="number" min={1} max={1_000_000} className={field} value={quantity} onChange={(event) => setQuantity(event.target.value)} data-testid="connect-import-quantity" /></label>}
      {required.map(([key, spec]) => (
        <label key={key} className="block">{spec.label}
          {spec.options?.length
            ? <select required className={field} value={attributes[key] ?? ""} onChange={(event) => setAttributes({ ...attributes, [key]: event.target.value })} data-testid={`connect-import-attribute-${key}`}><option value="">اختر</option>{spec.options.map((option) => <option key={option} value={option}>{option}</option>)}</select>
            : <input required type={spec.type === "number" ? "number" : "text"} step="any" min={spec.minimum} max={spec.maximum} maxLength={spec.maxLength ?? 160} className={field} value={attributes[key] ?? ""} onChange={(event) => setAttributes({ ...attributes, [key]: event.target.value })} data-testid={`connect-import-attribute-${key}`} />}
        </label>
      ))}
      <label className="flex min-h-11 items-center gap-2"><input required type="checkbox" checked={sharePhone} onChange={(event) => setSharePhone(event.target.checked)} data-testid="connect-import-share-phone" />أوافق على إظهار رقم هاتفي للمشترين على هذا المنتج</label>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      <Button type="submit" disabled={busy || !photo || !sharePhone} data-testid="connect-import-submit">{busy ? "جارٍ النشر…" : "أكّد وانشر في جاسم"}</Button>
    </form>
  );
}
