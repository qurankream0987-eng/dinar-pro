import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { PencilLine } from "lucide-react";
import { Button } from "@/ui/Button";
import { aiQueryKeys } from "./ai-api";

/**
 * C2 step 4 — edit a seller draft from its card. The card sends typed edits with the version it
 * shows (card.taskSeq); the server applies them through the chat's own draft code, or answers
 * that the draft changed (the current card then appears) or why an edit was refused. The card
 * never computes or assumes a value: after any answer the conversation is read again.
 */
type Field = "TITLE" | "PRICE" | "QUANTITY" | "DESCRIPTION";
const FIELDS: { field: Field; label: string; inputMode?: "decimal" | "numeric"; multiline?: boolean }[] = [
  { field: "TITLE", label: "العنوان" },
  { field: "PRICE", label: "السعر", inputMode: "decimal" },
  { field: "QUANTITY", label: "الكمية", inputMode: "numeric" },
  { field: "DESCRIPTION", label: "الوصف", multiline: true },
];

type Card = { conversationId?: string; surfaceId?: string; taskId?: string; taskSeq?: number };

export function DraftCardEditor({ card, draftStep, active }: { card: Card | undefined; draftStep?: string; active: boolean }) {
  const queryClient = useQueryClient();
  const [values, setValues] = useState<Partial<Record<Field, string>>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "info" | "error"; text: string; fields?: string[] } | null>(null);
  if (!active || !card?.conversationId || !card.surfaceId || !card.taskId?.startsWith("draft:") || card.taskSeq === undefined) return null;
  if (["publish_review", "choose_draft", "published", "cancelled"].includes(draftStep ?? "")) return null;
  const { conversationId, surfaceId, taskId, taskSeq } = card;

  const edits = FIELDS.flatMap(({ field }) => {
    const value = values[field]?.trim();
    return value ? [{ field, value }] : [];
  });

  async function submit() {
    if (!edits.length || busy) return;
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch(`/api/ai/conversations/${encodeURIComponent(conversationId)}/card-actions`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ schemaVersion: 1, conversationId, surfaceId, taskId, expectedTaskSeq: taskSeq, actionId: "EDIT_FIELDS", edits, idempotencyKey: crypto.randomUUID() }),
      });
      const result = await response.json().catch(() => null) as { status?: string; message?: string; fields?: string[]; error?: string } | null;
      if (result?.status === "APPLIED") {
        setValues({});
        setNotice({ tone: "info", text: result.message ?? "حدّثت المسودة." });
      } else if (result?.status === "STALE") {
        setNotice({ tone: "info", text: result.message ?? "تغيّرت المسودة؛ هذه النسخة الحالية." });
      } else {
        setNotice({ tone: "error", text: result?.message ?? result?.error ?? "تعذّر تطبيق التعديل.", fields: result?.fields });
      }
      // The server's copy is the truth: read the conversation again in every case.
      await queryClient.invalidateQueries({ queryKey: aiQueryKeys().conversation(conversationId) });
    } catch {
      setNotice({ tone: "error", text: "تعذّر الاتصال. لم يتغيّر شيء؛ حاول مجددًا." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <details className="mt-3 rounded-xl border border-border bg-card text-sm" data-testid="draft-card-editor">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2 font-semibold text-primary [&::-webkit-details-marker]:hidden">
        <PencilLine size={15} aria-hidden />
        عدّل من البطاقة
      </summary>
      <form
        className="space-y-3 border-t border-border px-3 py-3"
        onSubmit={(event) => { event.preventDefault(); void submit(); }}
        aria-busy={busy}
      >
        {FIELDS.map(({ field, label, inputMode, multiline }) => {
          const id = `draft-card-${field.toLowerCase()}`;
          const invalid = notice?.fields?.includes(field);
          const common = {
            id,
            value: values[field] ?? "",
            disabled: busy,
            "aria-invalid": invalid || undefined,
            "data-testid": `draft-card-input-${field.toLowerCase()}`,
            className: `w-full rounded-lg border ${invalid ? "border-destructive" : "border-border"} bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-primary`,
          };
          return (
            <div key={field} className="space-y-1">
              <label htmlFor={id} className="text-xs font-medium text-muted-foreground">{label}</label>
              {multiline
                ? <textarea {...common} rows={3} maxLength={2000} onChange={(e) => setValues((v) => ({ ...v, [field]: e.target.value }))} />
                : <input {...common} inputMode={inputMode} maxLength={field === "TITLE" ? 120 : 20} onChange={(e) => setValues((v) => ({ ...v, [field]: e.target.value }))} />}
            </div>
          );
        })}
        {notice && (
          <p role={notice.tone === "error" ? "alert" : "status"} className={`text-xs leading-5 ${notice.tone === "error" ? "text-destructive" : "text-muted-foreground"}`} data-testid="draft-card-notice">
            {notice.text}
          </p>
        )}
        <Button type="submit" size="sm" disabled={busy || !edits.length} data-testid="draft-card-save">
          {busy ? "جارٍ الحفظ…" : "حفظ التعديلات"}
        </Button>
        <p className="text-xs leading-5 text-muted-foreground">التصنيف والصور والتواصل تُعدَّل من المحادثة.</p>
      </form>
    </details>
  );
}
