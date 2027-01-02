/**
 * PDF-to-Product-Catalog upload from the conversation composer. The PDF goes to the merchant's own
 * conversation as the raw body; the server answers with the import and writes the card itself.
 */
import { CATALOG_IMPORT_MAX_BYTES, SHEET_IMPORT_TYPES } from "@workspace/api-zod/catalog-import";

export const isCatalogPdf = (file: File) => file.type === "application/pdf" || /\.pdf$/i.test(file.name);

/** An Excel or CSV price list, by its name: Windows gives a .csv file Excel's own type. */
export const isPriceSheet = (file: File) => /\.(?:xlsx|xls|csv)$/i.test(file.name);
export const SHEET_ACCEPT = ".xlsx,.csv";

/** Same limits as the server, so the merchant hears them before uploading. */
export function catalogPdfProblem(file: File) {
  if (file.size < 1) return "الملف فارغ.";
  if (file.size > CATALOG_IMPORT_MAX_BYTES) return "حجم الملف أكبر من 10 ميغابايت. قسّمه إلى ملفات أصغر.";
  return "";
}

export async function uploadCatalogPdf(file: File, conversationId: string): Promise<{ id: string }> {
  const problem = catalogPdfProblem(file);
  if (problem) throw new Error(problem);
  const type = !isPriceSheet(file) ? "application/pdf" : /\.csv$/i.test(file.name) ? SHEET_IMPORT_TYPES[1] : SHEET_IMPORT_TYPES[0];
  const response = await fetch(`/api/catalog-imports?conversationId=${encodeURIComponent(conversationId)}`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": type, "X-File-Name": encodeURIComponent(file.name.slice(0, 200)) },
    body: file,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof body?.error === "string" ? body.error : "تعذر قراءة الملف الآن.");
  return { id: String(body.id) };
}

/** «جاسم يقرأ PDF»: the file is read into the conversation; a sale request with it goes to the catalog import. */
export async function uploadDocumentPdf(file: File, conversationId: string, userText: string): Promise<
  { mode: "CATALOG" } | { mode: "DOCUMENT"; messages: Array<{ id: string; role: "USER" | "ASSISTANT"; body: string; createdAt: string; blocks: never[] }> }
> {
  const problem = catalogPdfProblem(file);
  if (problem) throw new Error(problem);
  const response = await fetch(`/api/ai/conversations/${encodeURIComponent(conversationId)}/documents`, {
    method: "POST",
    credentials: "include",
    headers: {
      "content-type": "application/pdf",
      "X-File-Name": encodeURIComponent(file.name.slice(0, 200)),
      ...(userText ? { "X-User-Text": encodeURIComponent(userText.slice(0, 500)) } : {}),
    },
    body: file,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof body?.error === "string" ? body.error : "تعذر قراءة الملف الآن.");
  return body.mode === "CATALOG" ? { mode: "CATALOG" } : { mode: "DOCUMENT", messages: Array.isArray(body.messages) ? body.messages : [] };
}
