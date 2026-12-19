import { ComposedSurfaceSchema, type ComposedSurface } from "@workspace/api-zod/surface-composition";
import type { VisualAnalysis } from "./visual-search";

/**
 * Batch 2 (A3): what the vision model read off an invoice, receipt or document, as a read-only card
 * of the existing surface engine. Every value is text copied from the picture: it is shown as
 * read, never added up, converted or used for any action, and the card asks the user to check the
 * figures against the paper. Model text cannot add buttons: this card has none.
 */
type ImageDocument = NonNullable<VisualAnalysis["document"]>;

const TYPE_LABEL: Record<ImageDocument["type"], string> = { INVOICE: "فاتورة", RECEIPT: "إيصال", DOCUMENT: "مستند", OTHER: "ورقة" };
const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

export function imageDocumentSurface(document: ImageDocument): ComposedSurface | undefined {
  const facts = [
    { label: "النوع", value: TYPE_LABEL[document.type] },
    ...(document.issuer ? [{ label: "الجهة", value: clip(document.issuer, 120) }] : []),
    ...(document.date ? [{ label: "التاريخ", value: clip(document.date, 40), ltr: true }] : []),
    ...(document.total ? [{ label: "الإجمالي المكتوب", value: clip(`${document.total}${document.currency ? ` ${document.currency}` : ""}`, 60), ltr: true, emphasis: "STRONG" as const }] : []),
  ];
  const items = (document.items ?? []).slice(0, 20);
  if (facts.length === 1 && !items.length) return undefined;
  const parsed = ComposedSurfaceSchema.safeParse({
    version: 1,
    label: "قراءة المستند",
    size: "MEDIUM",
    state: "READY",
    testId: "image-document",
    sections: [
      { type: "header", title: `ما قرأته من ${TYPE_LABEL[document.type]} في الصورة`, icon: "RECEIPT", source: "من الصورة كما كُتبت" },
      { type: "facts", rows: facts },
      ...(items.length
        ? [{
            type: "table" as const,
            label: "البنود",
            columns: [
              { key: "name", label: "البند", kind: "TEXT" as const },
              { key: "qty", label: "الكمية", kind: "TEXT" as const },
              { key: "amount", label: "المبلغ", kind: "TEXT" as const },
            ],
            rows: items.map((item, index) => ({
              key: `i${index + 1}`,
              cells: [{ display: clip(item.name, 120) }, { display: item.quantity ? clip(item.quantity, 20) : null }, { display: item.amount ? clip(item.amount, 30) : null }],
            })),
            source: "من الصورة",
          }]
        : []),
      { type: "notice", tone: "WARNING", text: "تحقق من الأرقام: هذه قراءة آلية للصورة وقد تخطئ في رقم أو فاصلة. لم أجمع البنود ولم أنفذ أي إجراء.", testId: "image-document-check" },
    ],
  });
  return parsed.success ? parsed.data : undefined;
}
