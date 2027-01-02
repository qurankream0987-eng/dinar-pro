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
  // An offer stated with its own price is a sale even without «أبيع»; a question about a price is not.
  if (/(?:أبيع|ابيع|بيع|للبيع|أنشر|انشر|نشر|أعرض|اعرض|إعلان|اعلان|مسودة)/u.test(text)) return true;
  const statedPrice = /(?:السعر|سعره|سعرها|بسعر)\s*[:：]?\s*\d|\d[\d.,]*\s*(?:دينار|د\.ا|دولار|ريال|درهم|جنيه|ليرة|JOD|KWD|USD|SAR|AED)/iu;
  return statedPrice.test(text) && !/[؟?]|(?:^|\s)هل(?:\s|$)/u.test(text);
}

/** The draft card's «أرسل صورة المنتج» opens the composer's own file picker. */
export const PICK_PHOTO_EVENT = "dinar:pick-photo";
