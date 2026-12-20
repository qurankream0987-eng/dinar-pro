/**
 * Deal thread PR-3: one checked photo per party inside a deal conversation (DINAR_DEAL_THREAD).
 *
 * The photo is the sender's private search photo (`visual-search/<owner>/…`, already checked for
 * owner, size, type and magic bytes). Before anyone else can see it:
 *   1. its metadata is removed (EXIF/GPS, XMP, IPTC, text chunks), so no location or device leaks;
 *   2. the local OCR engine reads it and a phone number, email or link in the picture refuses it,
 *      the same contact rule the thread applies to text. No OCR engine → no photo (fail closed);
 *      nothing is sent to any outside service and no model is called;
 *   3. the cleaned bytes are sealed under `deal-photos/<sender>/<message>.<ext>`, private, and
 *      served only to the two parties of the thread (404 for anyone else).
 * Nothing here is paid and nothing reaches a provider.
 */
import { createHash } from "node:crypto";
import { resolveOcrPort, type OcrPort } from "../catalog/ocr-port";
import { ObjectNotFoundError, ObjectStorageService } from "./objectStorage";
import { loadVisualSearchImage } from "./visual-search-images";
import type { ObjectFileLike } from "./objectStorageTypes";

export const DEAL_PHOTO_PREFIX = "deal-photos";
/** Owner decision 2026-12-20: one checked photo per party in a thread. */
export const DEAL_PHOTOS_PER_PARTY = 1;

const EXTENSIONS: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const SEALED = /^\/objects\/deal-photos\/([0-9a-f-]{36})\/inq-([0-9a-f-]{36})\.(jpg|png|webp)$/i;

const fail = (status: number, message: string, code: string) => Object.assign(new Error(message), { status, code });

export function isSealedDealPhotoPath(objectPath: string, senderId?: string) {
  const match = SEALED.exec(objectPath);
  return Boolean(match && ID.test(match[1]!) && ID.test(match[2]!) && (!senderId || match[1] === senderId));
}

// ─── Metadata removal ────────────────────────────────────────────────────────

/** JPEG: keeps every segment except APP1 (EXIF/XMP), APP13 (IPTC) and comments. */
function stripJpeg(bytes: Buffer): Buffer {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) throw fail(400, "محتوى الملف لا يطابق نوع الصورة.", "DEAL_PHOTO_INVALID");
  const parts: Buffer[] = [bytes.subarray(0, 2)];
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) throw fail(400, "تعذر قراءة الصورة.", "DEAL_PHOTO_INVALID");
    const marker = bytes[offset + 1]!;
    if (marker === 0xff) { offset += 1; continue; }
    // Start of scan: the compressed image follows to the end; it carries no metadata segments.
    if (marker === 0xda) { parts.push(bytes.subarray(offset)); return Buffer.concat(parts); }
    if (marker === 0xd9) { parts.push(bytes.subarray(offset, offset + 2)); return Buffer.concat(parts); }
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { parts.push(bytes.subarray(offset, offset + 2)); offset += 2; continue; }
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > bytes.length) throw fail(400, "تعذر قراءة الصورة.", "DEAL_PHOTO_INVALID");
    const drop = marker === 0xe1 || marker === 0xed || marker === 0xfe;
    if (!drop) parts.push(bytes.subarray(offset, offset + 2 + length));
    offset += 2 + length;
  }
  throw fail(400, "تعذر قراءة الصورة.", "DEAL_PHOTO_INVALID");
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PNG_DROPPED = new Set(["eXIf", "tEXt", "zTXt", "iTXt", "tIME"]);
/** PNG: drops EXIF and text chunks; chunk CRCs of the kept chunks are untouched. */
function stripPng(bytes: Buffer): Buffer {
  if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) throw fail(400, "محتوى الملف لا يطابق نوع الصورة.", "DEAL_PHOTO_INVALID");
  const parts: Buffer[] = [PNG_SIGNATURE];
  let offset = 8;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    const end = offset + 12 + length;
    if (end > bytes.length) throw fail(400, "تعذر قراءة الصورة.", "DEAL_PHOTO_INVALID");
    if (!PNG_DROPPED.has(type)) parts.push(bytes.subarray(offset, end));
    offset = end;
    if (type === "IEND") return Buffer.concat(parts);
  }
  throw fail(400, "تعذر قراءة الصورة.", "DEAL_PHOTO_INVALID");
}

/** WebP: drops EXIF and XMP chunks, clears their VP8X flags and rewrites the RIFF size. */
function stripWebp(bytes: Buffer): Buffer {
  if (bytes.length < 12 || bytes.toString("ascii", 0, 4) !== "RIFF" || bytes.toString("ascii", 8, 12) !== "WEBP")
    throw fail(400, "محتوى الملف لا يطابق نوع الصورة.", "DEAL_PHOTO_INVALID");
  const chunks: Buffer[] = [];
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const type = bytes.toString("ascii", offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const end = offset + 8 + size + (size % 2);
    if (offset + 8 + size > bytes.length) throw fail(400, "تعذر قراءة الصورة.", "DEAL_PHOTO_INVALID");
    if (type !== "EXIF" && type !== "XMP ") {
      const chunk = Buffer.from(bytes.subarray(offset, Math.min(end, bytes.length)));
      if (type === "VP8X" && chunk.length > 8) chunk[8] = chunk[8]! & ~0x0c;
      chunks.push(chunk);
    }
    offset = end;
  }
  const body = Buffer.concat(chunks);
  const header = Buffer.alloc(12);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(body.length + 4, 4);
  header.write("WEBP", 8, "ascii");
  return Buffer.concat([header, body]);
}

export function stripImageMetadata(bytes: Buffer, contentType: string): Buffer {
  if (contentType === "image/jpeg") return stripJpeg(bytes);
  if (contentType === "image/png") return stripPng(bytes);
  if (contentType === "image/webp") return stripWebp(bytes);
  throw fail(400, "اختر صورة JPEG أو PNG أو WebP.", "DEAL_PHOTO_INVALID");
}

// ─── Contact screen (local OCR only) ─────────────────────────────────────────

let injectedOcr: OcrPort | null | undefined;
/** Tests only: a fake local OCR port, or `null` to simulate an engine that is not installed. */
export function setDealPhotoOcrForTests(port: OcrPort | null | undefined) {
  injectedOcr = port;
}

const CONTACT_IN_TEXT = /(?:\+?\d[\d\s\-.]{6,}\d)|[\w.+-]+@[\w-]+\.[\w.]+|https?:\/\/|www\.|wa\.me|t\.me|(?:^|\s)(?:واتس|واتساب|whatsapp|تلفون|هاتف|موبايل|جوال|اتصل)(?:\s|$)/iu;

/** True when the photo's readable text carries a phone number, an email, a link or a contact cue. */
export function textHasContact(text: string): boolean {
  const ascii = text.replace(/[٠-٩]/gu, (digit) => String("٠١٢٣٤٥٦٧٨٩".indexOf(digit))).replace(/[۰-۹]/gu, (digit) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(digit)));
  return CONTACT_IN_TEXT.test(ascii);
}

export type DealPhotoScan = { status: "CLEAN" } | { status: "CONTACT" } | { status: "UNAVAILABLE"; reason: string };

export async function scanDealPhoto(bytes: Buffer): Promise<DealPhotoScan> {
  if (injectedOcr === null) return { status: "UNAVAILABLE", reason: "OCR_NOT_INSTALLED" };
  const resolution = await resolveOcrPort(injectedOcr ? { injected: injectedOcr } : {});
  if (!resolution.available) return { status: "UNAVAILABLE", reason: resolution.code };
  try {
    const page = await resolution.port.recognize(new Uint8Array(bytes), 1);
    const text = [page.text, ...page.words.map((word) => word.text)].join(" ");
    return textHasContact(text) ? { status: "CONTACT" } : { status: "CLEAN" };
  } catch {
    return { status: "UNAVAILABLE", reason: "OCR_FAILED" };
  } finally {
    await (resolution.port as Partial<{ dispose(): Promise<void> }>).dispose?.().catch(() => undefined);
  }
}

export const DEAL_PHOTO_MESSAGES = {
  CONTACT: "الصورة تحتوي على رقم هاتف أو بريد أو رابط، والأرقام لا تُشارك عبر محادثة الصفقة إلا بموافقة صاحبها. اختر صورة أخرى. لم يُرسل شيء.",
  UNAVAILABLE: "لا أستطيع فحص الصورة الآن (فحص النص في الصور غير متاح)، فلم أرسلها. أرسل وصفًا بالكلمات أو حاول لاحقًا. لم يُرسل شيء.",
} as const;

// ─── Check, seal, serve ──────────────────────────────────────────────────────

export type CheckedDealPhoto = { sourcePath: string; contentType: string; sha256: string };

/** The review step: the sender's own photo, cleaned and screened. Throws a 4xx with an Arabic reason. */
export async function checkDealPhoto(sourcePath: string, senderId: string, storage = new ObjectStorageService()): Promise<CheckedDealPhoto> {
  const image = await loadVisualSearchImage(sourcePath, senderId, { requireOwnerAccess: true }, storage);
  const cleaned = stripImageMetadata(image.bytes, image.contentType);
  const scan = await scanDealPhoto(cleaned);
  if (scan.status === "CONTACT") throw fail(409, DEAL_PHOTO_MESSAGES.CONTACT, "DEAL_PHOTO_CONTACT");
  if (scan.status === "UNAVAILABLE") throw fail(503, DEAL_PHOTO_MESSAGES.UNAVAILABLE, "DEAL_PHOTO_UNCHECKED");
  return { sourcePath, contentType: image.contentType, sha256: image.sha256 };
}

/**
 * The send step: the very bytes that were reviewed (same sha256), cleaned again and sealed for the
 * thread. Idempotent per message id: a retry finds the sealed copy and returns it.
 */
export async function sealDealPhoto(input: { checked: CheckedDealPhoto; senderId: string; messageUuid: string }, storage = new ObjectStorageService()) {
  const extension = EXTENSIONS[input.checked.contentType];
  if (!extension || !ID.test(input.messageUuid)) throw fail(400, "الصورة غير صالحة.", "DEAL_PHOTO_INVALID");
  const objectPath = `/objects/${DEAL_PHOTO_PREFIX}/${input.senderId}/inq-${input.messageUuid}.${extension}`;
  try {
    const existing = await storage.getObjectEntityFile(objectPath);
    const [exists] = await existing.exists();
    if (exists) return { objectPath, contentType: input.checked.contentType };
  } catch (error) {
    if (!(error instanceof ObjectNotFoundError)) throw error;
  }
  const image = await loadVisualSearchImage(input.checked.sourcePath, input.senderId, { requireOwnerAccess: true }, storage);
  if (image.sha256 !== input.checked.sha256 || image.contentType !== input.checked.contentType)
    throw fail(409, "تغيّرت الصورة منذ مراجعتها؛ أرفقها من جديد. لم يُرسل شيء.", "DEAL_PHOTO_CHANGED");
  const cleaned = stripImageMetadata(image.bytes, image.contentType);
  await storage.saveObjectEntityFromBuffer(objectPath, cleaned, image.contentType);
  await storage.trySetObjectEntityAclPolicy(objectPath, { owner: input.senderId, visibility: "private" });
  return { objectPath, contentType: image.contentType, sha256: createHash("sha256").update(cleaned).digest("hex") };
}

/** The sealed object for a party of its thread; the caller has already checked the party. */
export async function dealPhotoFile(objectPath: string, storage = new ObjectStorageService()): Promise<ObjectFileLike | undefined> {
  if (!isSealedDealPhotoPath(objectPath)) return undefined;
  try {
    return await storage.getObjectEntityFile(objectPath);
  } catch (error) {
    if (error instanceof ObjectNotFoundError) return undefined;
    throw error;
  }
}

/** Account closure: removes only this sender's sealed deal photos. */
export async function deleteDealPhotosForOwner(ownerId: string, storage = new ObjectStorageService()) {
  if (!ID.test(ownerId)) throw new Error("Deal-photo cleanup requires a valid account ID.");
  const files = (await storage.listObjectEntityFiles(`${DEAL_PHOTO_PREFIX}/${ownerId}/`))
    .filter((file) => isSealedDealPhotoPath(file.name.startsWith("/objects/") ? file.name : `/objects/${file.name}`, ownerId));
  let deleted = 0;
  for (const file of files) {
    await file.delete({ ignoreNotFound: true });
    deleted++;
  }
  return deleted;
}
