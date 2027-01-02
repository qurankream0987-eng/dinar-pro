/**
 * Photos for the products of a file under review (DINAR_SHEET_PHOTOS): taken with the phone or chosen,
 * many at once. The server places each on its product; one it is not sure of is shown with the likely
 * products first, and the merchant taps the right one. Nothing is published from here.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, X } from "lucide-react";
import type { CatalogImportView } from "@workspace/api-zod/catalog-import";
import { Button } from "@/ui/Button";
import { pendingItems } from "./catalog-import-model";
import { CATALOG_PHOTOS_EVENT, uploadCatalogPhoto } from "./upload";

type Unsure = { key: string; file: File; url: string; close: string[] };

export function PhotoBar({ view, onView }: { view: CatalogImportView; onView: (view: CatalogImportView) => void }) {
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [unsure, setUnsure] = useState<Unsure[]>([]);
  const [message, setMessage] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const section = useRef<HTMLElement>(null);
  const busy = useRef(false);
  const urls = useRef(new Set<string>());
  useEffect(() => () => urls.current.forEach((url) => URL.revokeObjectURL(url)), []);

  const missing = pendingItems(view).filter((item) => !item.hasImage);
  const waiting = missing.filter((item) => item.photoPending).length;

  const add = useCallback(async (files: File[], itemId?: string) => {
    if (busy.current || !files.length) return;
    busy.current = true;
    setMessage("");
    let placed = 0;
    let failed = "";
    setProgress({ done: 0, total: files.length });
    for (const [index, file] of files.entries()) {
      try {
        const result = await uploadCatalogPhoto(view.id, file, itemId);
        onView(result.view);
        placed += result.placed.length;
        if (!result.placed.length && !/\.zip$/i.test(file.name)) {
          const url = URL.createObjectURL(file);
          urls.current.add(url);
          setUnsure((current) => [...current, { key: url, file, url, close: result.close ?? [] }]);
        }
      } catch (cause) {
        failed = cause instanceof Error ? cause.message : "تعذر إرسال الصورة الآن.";
      }
      setProgress({ done: index + 1, total: files.length });
    }
    setProgress(undefined);
    busy.current = false;
    setMessage([placed ? placed === 1 ? "أضفت الصورة لمنتجها." : `الصور المضافة لمنتجاتها: ${placed}.` : "", failed].filter(Boolean).join(" "));
  }, [onView, view.id]);

  useEffect(() => {
    const take = (event: Event) => {
      const { importId, files } = (event as CustomEvent<{ importId: string; files: File[] }>).detail;
      if (importId !== view.id || busy.current) return;
      event.preventDefault();
      section.current?.scrollIntoView({ block: "center" });
      void add(files);
    };
    window.addEventListener(CATALOG_PHOTOS_EVENT, take);
    return () => window.removeEventListener(CATALOG_PHOTOS_EVENT, take);
  }, [add, view.id]);

  const forget = (one: Unsure) => {
    URL.revokeObjectURL(one.url);
    urls.current.delete(one.url);
    setUnsure((current) => current.filter((other) => other.key !== one.key));
  };
  const name = (id: string) => missing.find((item) => item.id === id)?.name;

  if (!missing.length && !unsure.length) return null;
  return (
    <section ref={section} className="space-y-3 border-b p-3 text-sm" aria-label="صور المنتجات" data-testid="catalog-import-photos">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">
          {waiting > 0 ? `أجلب الصور الآن، بقي ${waiting}.` : `منتجات بلا صورة: ${missing.length}. المنتج يحتاج صورة ليُنشر.`}
        </span>
        <input
          ref={input}
          type="file"
          multiple
          accept="image/jpeg,image/png,image/webp,.zip"
          className="sr-only"
          tabIndex={-1}
          aria-hidden
          data-testid="catalog-import-photo-input"
          onChange={(event) => {
            const files = [...(event.target.files ?? [])];
            event.target.value = "";
            void add(files);
          }}
        />
        <Button size="sm" variant="secondary" icon={<Camera className="h-4 w-4" />} disabled={Boolean(progress)} onClick={() => input.current?.click()} data-testid="catalog-import-photo-add">
          {progress ? `${progress.done} من ${progress.total}` : "أضف الصور"}
        </Button>
      </div>
      <p role="status" className="text-xs text-muted-foreground empty:hidden">{message}</p>
      {unsure.map((one) => (
        <div key={one.key} className="flex gap-3" data-testid="catalog-import-photo-unsure">
          <img src={one.url} alt="صورة تحتاج تحديد منتجها" className="h-20 w-20 shrink-0 rounded-xl object-cover" />
          <div className="min-w-0 flex-1 space-y-2">
            <p>لأي منتج هذه الصورة؟</p>
            <div className="flex flex-wrap gap-2">
              {one.close.filter(name).map((id) => (
                <Button key={id} size="sm" variant="secondary" disabled={Boolean(progress)} onClick={() => { forget(one); void add([one.file], id); }}>{name(id)}</Button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <select className="min-h-11 min-w-0 flex-1 rounded-lg border bg-background p-2" aria-label="اختر المنتج" value="" disabled={Boolean(progress)} onChange={(event) => { const id = event.target.value; forget(one); void add([one.file], id); }}>
                <option value="">اختر المنتج</option>
                {missing.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
              </select>
              <Button size="sm" variant="ghost" aria-label="تجاهل هذه الصورة" icon={<X className="h-4 w-4" />} onClick={() => forget(one)} />
            </div>
          </div>
        </div>
      ))}
    </section>
  );
}
