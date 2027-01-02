/**
 * PDF-to-Product-Catalog upload from the conversation composer. The PDF goes to the merchant's own
 * conversation as the raw body; the server answers with the import and writes the card itself.
 */
import { CATALOG_IMPORT_MAX_BYTES, CatalogPhotoResult, PHOTO_ZIP_MAX_BYTES, PHOTO_ZIP_TYPE, SHEET_IMPORT_TYPES } from "@workspace/api-zod/catalog-import";

export const isCatalogPdf = (file: File) => file.type === "application/pdf" || /\.pdf$/i.test(file.name);

/** An Excel or CSV price list, by its name: Windows gives a .csv file Excel's own type. */
export const isPriceSheet = (file: File) => /\.(?:xlsx|xls|csv)$/i.test(file.name);
export const SHEET_ACCEPT = ".xlsx,.csv";

/** A ZIP of product photos, with or without the price list in it (DINAR_SHEET_PHOTOS). */
export const isPhotoZip = (file: File) => /\.zip$/i.test(file.name);

/** Same limits as the server, so the merchant hears them before uploading. */
export function catalogPdfProblem(file: File) {
  if (file.size < 1) return "الملف فارغ.";
  if (isPhotoZip(file)) return file.size > PHOTO_ZIP_MAX_BYTES ? "الملف المضغوط أكبر من 40 ميغابايت. قسّم الصور على ملفين." : "";
  if (file.size > CATALOG_IMPORT_MAX_BYTES) return "حجم الملف أكبر من 10 ميغابايت. قسّمه إلى ملفات أصغر.";
  return "";
}

export async function uploadCatalogPdf(file: File, conversationId: string): Promise<{ id: string }> {
  const problem = catalogPdfProblem(file);
  if (problem) throw new Error(problem);
  const type = isPhotoZip(file) ? PHOTO_ZIP_TYPE : !isPriceSheet(file) ? "application/pdf" : /\.csv$/i.test(file.name) ? SHEET_IMPORT_TYPES[1] : SHEET_IMPORT_TYPES[0];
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

// ─── Photos for the products of a file under review ──────────────────────────────────────────────

/** Smaller and without the phone's place and device; the original when the browser cannot draw it. */
async function lighter(file: File): Promise<Blob> {
  if (file.size < 400_000 && file.type !== "image/heic") return file;
  try {
    const picture = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(picture.width, picture.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(picture.width * scale);
    canvas.height = Math.round(picture.height * scale);
    canvas.getContext("2d")!.drawImage(picture, 0, 0, canvas.width, canvas.height);
    picture.close();
    return (await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85))) ?? file;
  } catch {
    return file;
  }
}

type Detector = { detect(image: Blob): Promise<{ rawValue: string }[]> };
/** The barcode in the photo when the phone's browser can read one by itself; nothing is sent anywhere for it. */
async function barcodeIn(photo: Blob): Promise<string | undefined> {
  const Reader = (globalThis as { BarcodeDetector?: new (options: { formats: string[] }) => Detector }).BarcodeDetector;
  if (!Reader) return undefined;
  try {
    const found = await new Reader({ formats: ["ean_13", "ean_8", "upc_a"] }).detect(photo);
    return found.length === 1 && /^\d{8,14}$/.test(found[0]!.rawValue) ? found[0]!.rawValue : undefined;
  } catch {
    return undefined;
  }
}

/** Sends one photo (or a ZIP); the server places it, or says which products it may be. */
export async function uploadCatalogPhoto(importId: string, file: File, itemId?: string): Promise<CatalogPhotoResult> {
  const zip = isPhotoZip(file);
  const body = zip ? file : await lighter(file);
  const code = zip || itemId ? undefined : await barcodeIn(body);
  const query = new URLSearchParams({ ...(itemId ? { itemId } : {}), ...(code ? { code } : {}) }).toString();
  const response = await fetch(`/api/catalog-imports/${encodeURIComponent(importId)}/photos${query ? `?${query}` : ""}`, {
    method: "POST",
    credentials: "include",
    headers: { "content-type": zip ? PHOTO_ZIP_TYPE : body.type || "image/jpeg", "X-File-Name": encodeURIComponent(file.name.slice(0, 200)) },
    body,
  });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(typeof answer?.error === "string" ? answer.error : "تعذر إرسال الصورة الآن.");
  return CatalogPhotoResult.parse(answer);
}

/** Photos sent in the conversation while a file is under review go to its card; false when no card takes them. */
export const CATALOG_PHOTOS_EVENT = "jassim:catalog-photos";
export function offerPhotosToCard(importId: string, files: File[]): boolean {
  return !window.dispatchEvent(new CustomEvent(CATALOG_PHOTOS_EVENT, { cancelable: true, detail: { importId, files } }));
}
