import { useState } from "react";
import { PencilLine } from "lucide-react";
import { Button } from "@/ui/Button";

/**
 * Edit a published listing without leaving the chat (owner rule: one conversation). The card only
 * writes the seller's sentence — «الإعلان رقم 3: غيّر السعر إلى 8» — and sends it as a chat
 * message; the server resolves the position in the seller's own list, checks ownership and shows
 * the usual review card. Nothing changes before «نعم». The card never computes a value.
 */
type Field = "PRICE" | "QUANTITY" | "TITLE" | "DESCRIPTION" | "CITY";
const FIELDS: { field: Field; label: string; phrase: string; inputMode?: "decimal" | "numeric"; multiline?: boolean; min?: number }[] = [
  { field: "PRICE", label: "السعر", phrase: "السعر", inputMode: "decimal" },
  { field: "QUANTITY", label: "الكمية", phrase: "الكمية", inputMode: "numeric" },
  { field: "TITLE", label: "العنوان", phrase: "العنوان", min: 2 },
  { field: "DESCRIPTION", label: "الوصف", phrase: "الوصف", multiline: true, min: 10 },
  { field: "CITY", label: "المدينة", phrase: "المدينة" },
];

export function ListingChatEditor({ position, title, onSend }: { position: number; title: string; onSend: (message: string) => void }) {
  const [field, setField] = useState<Field>("PRICE");
  const [value, setValue] = useState("");
  const spec = FIELDS.find((item) => item.field === field)!;
  const trimmed = value.trim().replace(/\s+/g, spec.multiline ? " " : " ");
  const ready = trimmed.length >= (spec.min ?? 1);
  const send = (message: string) => {
    onSend(`الإعلان رقم ${position}: ${message}`);
    setValue("");
  };
  return (
    <details className="w-full rounded-xl border border-border bg-card text-sm" data-testid={`chat-listing-editor-${position}`}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2 font-semibold text-primary [&::-webkit-details-marker]:hidden">
        <PencilLine size={15} aria-hidden />
        تعديل في المحادثة
      </summary>
      <form
        className="space-y-3 border-t border-border px-3 py-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) send(`غيّر ${spec.phrase} إلى ${trimmed}`);
        }}
        aria-label={`تعديل «${title}»`}
      >
        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">ماذا تغيّر؟</span>
          <select className="h-11 w-full rounded-lg border border-border bg-background px-3" value={field} onChange={(event) => { setField(event.target.value as Field); setValue(""); }} data-testid={`chat-listing-editor-field-${position}`}>
            {FIELDS.map((item) => <option key={item.field} value={item.field}>{item.label}</option>)}
          </select>
        </label>
        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">القيمة الجديدة</span>
          {spec.multiline
            ? <textarea className="w-full rounded-lg border border-border bg-background px-3 py-2" rows={3} maxLength={1000} value={value} onChange={(event) => setValue(event.target.value)} data-testid={`chat-listing-editor-value-${position}`} />
            : <input className="h-11 w-full rounded-lg border border-border bg-background px-3" inputMode={spec.inputMode} maxLength={spec.field === "TITLE" ? 120 : 100} value={value} onChange={(event) => setValue(event.target.value)} data-testid={`chat-listing-editor-value-${position}`} />}
        </label>
        <Button type="submit" size="sm" disabled={!ready} data-testid={`chat-listing-editor-send-${position}`}>اعرض التغيير للمراجعة</Button>
        <div className="space-y-2 border-t border-border pt-3">
          <p className="text-xs font-medium text-muted-foreground">الصور</p>
          <div className="flex flex-wrap gap-2">
            {[1, 2, 3, 4].map((photo) => (
              <Button key={photo} type="button" size="sm" variant="secondary" onClick={() => send(`احذف الصورة ${["", "الأولى", "الثانية", "الثالثة", "الرابعة"][photo]}`)} data-testid={`chat-listing-editor-remove-photo-${position}-${photo}`}>
                احذف الصورة {photo}
              </Button>
            ))}
          </div>
          <p className="text-xs leading-5 text-muted-foreground">لإضافة صورة أو تبديلها: أرفق الصورة من زر الصور في المحادثة واكتب «الإعلان رقم {position}: أضف الصورة» أو «الإعلان رقم {position}: بدّل الصورة الأولى». يظهر التغيير للمراجعة قبل الحفظ.</p>
        </div>
      </form>
    </details>
  );
}
