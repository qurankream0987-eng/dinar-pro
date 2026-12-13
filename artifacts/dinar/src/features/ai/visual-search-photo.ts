/**
 * A photo the buyer took or chose to FIND a product. Marked by identity, so the send path
 * uploads it to the buyer's private visual-search namespace, never as a listing photo.
 */
const searchPhotos = new WeakSet<File>();

export function markSearchPhoto(file: File): File {
  searchPhotos.add(file);
  return file;
}

export function isSearchPhoto(file: File): boolean {
  return searchPhotos.has(file);
}

export const DEFAULT_PHOTO_SEARCH_MESSAGE = "جاسم، أريد هذا المنتج";

/** Sent when the user attaches one picture without words: the server asks what to do with it. */
export const NEUTRAL_PHOTO_MESSAGE = "أرفقت صورة";
export const NEUTRAL_PHOTOS_MESSAGE = "أرفقت صورًا";

/** An explicit request to sell or publish; only then (or with an open draft) is a picture a listing photo. */
export function saleRequested(text: string): boolean {
  return /(?:أبيع|ابيع|بيع|للبيع|أنشر|انشر|نشر|أعرض|اعرض|إعلان|اعلان|مسودة)/u.test(text);
}
