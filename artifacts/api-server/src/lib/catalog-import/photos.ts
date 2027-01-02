/**
 * Photos for the products of a file under review (DINAR_SHEET_PHOTOS, DINAR_SHARED_PRODUCT).
 *
 * - From a ZIP sent with the file or after it: each photo is named by its product's barcode or code.
 * - From a column of links: read once by the server through the guarded network, after the card is shown.
 * - From a phone: by the photo's name or the barcode the phone read; otherwise the configured vision model
 *   says what is printed on the package (one call for that photo, on the merchant's allowance) and code
 *   decides which row that is. A photo that fits no row clearly is given back for the merchant to place.
 * - From the same barcode at another supplier, whose own published photo and description are copied.
 *
 * A photo is a working copy of the import (private, without its metadata) until the merchant publishes.
 */
import { createHash } from "node:crypto";
import { and, asc, eq, inArray, ne, sql } from "drizzle-orm";
import { catalogImports, db, offers } from "@workspace/db";
import { ConnectNetwork } from "../../connect/network";
import { rasterType, storePhotoUrl } from "../../connect/store-photo";
import { visualSearchTerms, type VisualAnalysis } from "../../ai/visual-search";
import { stripImageMetadata } from "../deal-photos";
import { logger } from "../logger";
import { offerRowsByIds } from "../marketplace-listings";
import type { marketFor } from "../markets";
import { ObjectStorageService } from "../objectStorage";
import { listingReachable, publicListingGate } from "../public-listing";
import { openZip } from "./sheet-reader";

export const PHOTO_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
export const ZIP_TYPE = "application/zip";
export const PHOTO_LIMITS = { photoBytes: 5 * 1024 * 1024, zipBytes: 40 * 1024 * 1024, zipTotal: 120 * 1024 * 1024, zipEntries: 1_500, linkTotal: 300 * 1024 * 1024, together: 4 };

type FullMarket = Awaited<ReturnType<typeof marketFor>>;
export type PhotoItem = {
  id: string;
  state: string;
  name: string;
  imagePath?: string;
  /** Waiting to be read from this address, or copied from this listing of the same barcode. */
  photoUrl?: string;
  sharedFrom?: string;
  trade?: { barcode?: string; sku?: string };
  current?: unknown;
};
const open = (item: PhotoItem) => item.state === "PENDING" && !item.current;
export const wantsPhoto = (item: PhotoItem) => open(item) && !item.imagePath;
export const photoPending = (item: PhotoItem) => wantsPhoto(item) && Boolean(item.photoUrl || item.sharedFrom);

/** The bytes as a photo Jassim keeps: a known raster type, within size, without place or device. */
export function cleanPhoto(bytes: Buffer): { bytes: Buffer; type: string } | undefined {
  const type = rasterType(bytes);
  if (!type || !PHOTO_TYPES[type] || bytes.length > PHOTO_LIMITS.photoBytes) return undefined;
  try {
    return { bytes: stripImageMetadata(bytes, type), type };
  } catch {
    return undefined;
  }
}

/** Saves the working copy; its name carries its content, so a replaced photo is another file. */
export async function keepPhoto(ownerId: string, importId: string, itemId: string, photo: { bytes: Buffer; type: string }): Promise<string> {
  const path = `/objects/catalog-imports/${ownerId}/${importId}/${itemId}-${createHash("sha256").update(photo.bytes).digest("hex").slice(0, 12)}.${PHOTO_TYPES[photo.type]}`;
  await new ObjectStorageService().saveObjectEntityFromBuffer(path, photo.bytes, photo.type);
  return path;
}

// ─── Which product a photo is ────────────────────────────────────────────────────────────────────

const words = (text: string) =>
  text.normalize("NFKC").toLowerCase().replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x0660)).replace(/[ً-ٰٟـ]/g, "").replace(/[أإآ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const digits = (text: string) => text.replace(/^0+/, "");

/** By the photo's own name: the barcode, the code or the exact title, with or without «-1», «(2)» after it. */
export function itemByPhotoName<T extends PhotoItem>(items: T[], fileName: string): T | undefined {
  const stem = fileName.split(/[/\\]/).pop()!.replace(/\.[a-z0-9]{1,5}$/i, "").trim();
  const find = (name: string) => {
    if (!name) return undefined;
    const title = words(name);
    const found = items.filter(
      (item) => (item.trade?.barcode && /^\d{8,14}$/.test(name) && digits(item.trade.barcode) === digits(name)) || (item.trade?.sku && item.trade.sku.toLowerCase() === name.toLowerCase()) || (title && words(item.name) === title),
    );
    return found.length === 1 ? found[0] : undefined;
  };
  return find(stem) ?? find(stem.replace(/[\s_-]*(?:\(\d{1,2}\)|[\s_-]\d{1,2})$/, "").trim());
}

/** By what is printed on the package: the share of each product's own words that were read; a tie is no answer. */
export function itemsByPrintedWords<T extends PhotoItem>(items: T[], printed: string): { match?: T; close: T[] } {
  const read = new Set(words(printed).split(" ").filter((word) => word.length > 1 || /\d/.test(word)).map((word) => word.replace(/^ال(?=\p{L}{2})/u, "")));
  const ranked = items
    .map((item) => {
      const own = [...new Set(words(item.name).split(" ").filter((word) => word.length > 1 || /\d/.test(word)).map((word) => word.replace(/^ال(?=\p{L}{2})/u, "")))];
      const hit = own.filter((word) => read.has(word));
      return { item, score: own.length ? hit.length / own.length : 0, hit: hit.filter((word) => !/^\d+$/.test(word)).length };
    })
    .filter((one) => one.hit > 0)
    .sort((a, b) => b.score - a.score);
  const [first, second] = ranked;
  const sure = first && first.score >= 0.6 && first.score - (second?.score ?? 0) >= 0.2;
  return { ...(sure ? { match: first.item } : {}), close: ranked.slice(0, 3).map((one) => one.item) };
}

/** Everything the vision model read on the photo, as one line of words. */
export const printedOn = (analysis: VisualAnalysis) => [analysis.answer, visualSearchTerms(analysis), analysis.brand, analysis.model, ...analysis.keywords].filter(Boolean).join(" ");
export const READ_LABEL = "اقرأ الاسم والعلامة والحجم المطبوعة على العبوة كما هي.";

// ─── A ZIP ───────────────────────────────────────────────────────────────────────────────────────

const junk = (name: string) => /(?:^|\/)(?:__MACOSX\/|\.)/.test(name) || name.endsWith("/");
export type PhotoZip = { sheet?: { name: string; kind: "XLSX" | "CSV"; bytes: Buffer }; sheets: number; photos: { name: string; read: () => Buffer }[] };

/** The price file inside (if any) and its photos, read one at a time. Throws the reader's own refusals. */
export function openPhotoZip(bytes: Buffer): PhotoZip {
  const zip = openZip(bytes, { maxPartBytes: PHOTO_LIMITS.photoBytes * 2, maxTotalBytes: PHOTO_LIMITS.zipTotal });
  const names = zip.names.filter((name) => !junk(name)).slice(0, PHOTO_LIMITS.zipEntries);
  const sheets = names.filter((name) => /\.(?:xlsx|csv)$/i.test(name));
  return {
    sheets: sheets.length,
    ...(sheets.length === 1 ? { sheet: { name: sheets[0]!.split("/").pop()!, kind: /\.csv$/i.test(sheets[0]!) ? ("CSV" as const) : ("XLSX" as const), bytes: zip.read(sheets[0]!)! } } : {}),
    photos: names.filter((name) => /\.(?:jpe?g|png|webp)$/i.test(name)).map((name) => ({ name, read: () => zip.read(name)! })),
  };
}

/** Saves each photo whose name is a product's; the first photo of a product is the one kept. */
export async function placeZipPhotos<T extends PhotoItem>(items: T[], photos: PhotoZip["photos"], where: { ownerId: string; importId: string }) {
  const placed = new Map<string, string>();
  const unmatched: string[] = [];
  const targets = items.filter(wantsPhoto);
  for (const photo of [...photos].sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))) {
    const item = itemByPhotoName(targets, photo.name);
    if (item && placed.has(item.id)) continue;
    const clean = item && cleanPhoto(photo.read());
    if (!clean) unmatched.push(photo.name.split("/").pop()!.slice(0, 60));
    else placed.set(item.id, await keepPhoto(where.ownerId, where.importId, item.id, clean));
  }
  return { placed, unmatched };
}

// ─── The same barcode at another supplier ────────────────────────────────────────────────────────

/** A real product number (GTIN check digit); a shop's own made-up number never joins two products. */
export function isGtin(code: string): boolean {
  if (!/^(?:\d{8}|\d{12,14})$/.test(code)) return false;
  const padded = code.padStart(14, "0");
  // 20–29 are for use inside one shop.
  if (/^(?:02|002)\d+$/.test(padded) || /^2\d{7}$/.test(code)) return false;
  const sum = [...padded.slice(0, 13)].reduce((total, digit, index) => total + Number(digit) * (index % 2 ? 1 : 3), 0);
  return (10 - (sum % 10)) % 10 === Number(padded[13]);
}

export type SharedProduct = { listingId: string; description: string; categoryId?: string; photo: string };
const BARCODE = sql<string>`${offers.data} #>> '{catalogImport,barcode}'`;
/** For each barcode, the oldest public listing of another seller in this market that shows its own photo. */
export async function sharedProducts(market: FullMarket, ownerId: string, barcodes: string[]): Promise<Map<string, SharedProduct>> {
  const codes = [...new Set(barcodes.filter(isGtin))];
  const found = new Map<string, SharedProduct>();
  if (!codes.length) return found;
  const rows = await db.select({ id: offers.id, barcode: BARCODE }).from(offers).where(and(eq(offers.marketId, market.id), eq(offers.status, "PUBLISHED"), ne(offers.sellerId, ownerId), inArray(BARCODE, codes))).orderBy(asc(offers.createdAt)).limit(1_000);
  const [records, isPublic] = await Promise.all([offerRowsByIds(market.id, rows.map((row) => row.id)), publicListingGate(market)]);
  const byId = new Map(records.filter((row) => listingReachable(row, market) && isPublic(row)).map((row) => [row.offer.id, row.offer]));
  for (const row of rows) {
    const offer = byId.get(row.id);
    const photo = offer?.data.imageUrl;
    if (!offer || found.has(row.barcode) || typeof photo !== "string" || !photo.startsWith("/objects/listing-photos/")) continue;
    found.set(row.barcode, { listingId: offer.id, description: String(offer.data.description ?? ""), ...(typeof offer.data.categoryId === "string" ? { categoryId: offer.data.categoryId } : {}), photo });
  }
  return found;
}

// ─── Reading links and copying, after the card is shown ──────────────────────────────────────────

/** A link as the file wrote it: a full web address of a picture, never a path or a shared page's name. */
export const photoLink = (raw: string) => (/^https?:\/\//i.test(raw.trim()) ? storePhotoUrl(raw.trim().replace(/^http:/i, "https:"), "photo.invalid") : undefined);

async function readLink(url: string, network: ConnectNetwork): Promise<Buffer | undefined> {
  const target = new URL(url);
  const response = await network.request(url, [target.hostname], { headers: { accept: "image/webp,image/png,image/jpeg" }, maxBytes: PHOTO_LIMITS.photoBytes, binary: true, allowedQueryKeys: [...target.searchParams.keys()] });
  return response.bytes;
}

/** Where links are read from; a test puts its own in (ConnectNetwork itself refuses that outside a disposable database). */
export const photoNetwork = { open: () => new ConnectNetwork({ timeoutMs: 9_000 }) };

const running = new Map<string, Promise<void>>();
/** Starts (or joins) the reading of an import's waiting photos. Asked again on each view, so a restart resumes it. */
export function fillCatalogPhotos(importId: string): Promise<void> {
  const known = running.get(importId);
  if (known) return known;
  const job = fill(importId, photoNetwork.open())
    .catch((error) => logger.warn({ err: error, importId }, "Catalog import: waiting photos were not all read"))
    .finally(() => running.delete(importId));
  running.set(importId, job);
  return job;
}

async function fill(importId: string, network: ConnectNetwork) {
  const storage = new ObjectStorageService();
  let read = 0;
  let linked = 0;
  for (;;) {
    const [row] = await db.select().from(catalogImports).where(eq(catalogImports.id, importId));
    if (!row || row.status !== "REVIEW") break;
    const batch = (row.items as PhotoItem[]).filter(photoPending).slice(0, PHOTO_LIMITS.together * 2);
    if (!batch.length) break;
    const results = new Map<string, { path?: string; url?: string; shared?: string }>();
    const one = async (item: PhotoItem) => {
      // The supplier's own link first; what another supplier shows only when there is none.
      const fromLink = Boolean(item.photoUrl);
      let path: string | undefined;
      try {
        let bytes: Buffer | undefined;
        if (fromLink) bytes = read < PHOTO_LIMITS.linkTotal ? await readLink(item.photoUrl!, network) : undefined;
        else {
          const [source] = await db.select({ data: offers.data }).from(offers).where(and(eq(offers.id, item.sharedFrom!), eq(offers.status, "PUBLISHED")));
          if (typeof source?.data.imageUrl === "string") [bytes] = (await (await storage.getObjectEntityFile(source.data.imageUrl)).download()) as [Buffer];
        }
        read += bytes?.length ?? 0;
        const photo = bytes && cleanPhoto(bytes);
        if (photo) path = await keepPhoto(row.ownerUserId, importId, item.id, photo);
      } catch {
        path = undefined;
      }
      if (path && fromLink) linked++;
      results.set(item.id, { ...(path ? { path } : {}), ...(fromLink ? { url: item.photoUrl! } : { shared: item.sharedFrom! }) });
    };
    for (let at = 0; at < batch.length; at += PHOTO_LIMITS.together) await Promise.all(batch.slice(at, at + PHOTO_LIMITS.together).map(one));
    // The revision does not move: a photo arriving never makes the merchant's open card stale.
    const unused = await db.transaction(async (tx) => {
      const [now] = await tx.select().from(catalogImports).where(eq(catalogImports.id, importId)).for("update");
      const items = structuredClone((now?.items ?? []) as PhotoItem[]);
      const left: string[] = [];
      let failed = 0;
      for (const [id, result] of results) {
        const item = items.find((candidate) => candidate.id === id);
        if (!item || now!.status !== "REVIEW" || !wantsPhoto(item)) {
          if (result.path) left.push(result.path);
          continue;
        }
        if (result.path) item.imagePath = result.path;
        else if (result.url) failed++;
        if (result.url || result.path) delete item.photoUrl;
        if (result.shared || result.path) delete item.sharedFrom;
      }
      const notes = [...((now?.notes ?? []) as { code: string; count?: number }[])];
      if (failed) {
        const note = notes.find((candidate) => candidate.code === "PHOTO_LINKS_FAILED");
        if (note) note.count = (note.count ?? 0) + failed;
        else notes.push({ code: "PHOTO_LINKS_FAILED", count: failed });
      }
      if (now) await tx.update(catalogImports).set({ items, notes }).where(eq(catalogImports.id, importId));
      return left;
    });
    for (const path of unused) await (await storage.getObjectEntityFile(path).catch(() => null))?.delete({ ignoreNotFound: true });
  }
  if (read) logger.info({ event: "catalog_import_photos", importId, bytes: read, linked }, "Catalog import photos read");
}
