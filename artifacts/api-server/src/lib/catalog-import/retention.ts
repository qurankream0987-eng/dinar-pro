/**
 * Lifecycle of PDF catalog imports (docs/catalog-import/PDF-CATALOG-IMPORT-REVIEW-AR.md §6).
 *
 * What an import keeps in object storage is a working copy for the merchant's review: the source PDF
 * and the product photos found in it, under `catalog-imports/<owner>/<import>/`. Nothing else ever
 * points at those files: an approved product gets its own sealed listing photo (a copy), and the
 * listing photo validators refuse this prefix. So:
 *
 * - A review left untouched for `reviewIdleMs` expires: the import is closed (DISCARDED with an
 *   EXPIRED note, so a late tap gets the usual "changed" answer) and its files are removed.
 * - A finished import (SAVED or DISCARDED) drops its files `finishedFilesMs` after its last change;
 *   the record (names, prices, pages) stays as the merchant's trace until the account is deleted.
 * - Files with no record that names them (an upload interrupted before its record, a record already
 *   cleaned) are removed once older than `orphanMs`.
 * - Account deletion removes the records in the closing transaction and the files right after.
 *
 * - Publication intents (`publish-<listing>.intent`, written before an approval seals a product photo)
 *   are resolved right after the approval's transaction, and by the sweep for an approval that never
 *   got there (a crash): a photo whose listing row was not committed is made private and removed, so
 *   a rolled-back publication never leaves a public photo behind (§11).
 *
 * Safety: only canonical paths under this prefix are touched; a path is never removed while a
 * REVIEW import names it, nor if any listing references it (defensive check); expiry is a guarded
 * UPDATE (status still REVIEW and still idle), so a merchant acting at the same moment wins.
 */
import { and, eq, inArray, lt, ne, sql } from "drizzle-orm";
import { catalogImports, db, offers } from "@workspace/db";
import { ObjectStorageService } from "../objectStorage";
import type { ObjectFileLike } from "../objectStorageTypes";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

export const CATALOG_IMPORT_RETENTION = {
  reviewIdleMs: 7 * DAY,
  finishedFilesMs: 7 * DAY,
  orphanMs: DAY,
  /** An intent younger than this is left alone by the sweep (its approval may still be running). */
  publishIntentMs: 10 * 60 * 1000,
  sweepIntervalMs: HOUR,
  batch: 200,
} as const;

export const CATALOG_IMPORT_PREFIX = "catalog-imports";
const uuid = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const canonical = new RegExp(`^/objects/${CATALOG_IMPORT_PREFIX}/(${uuid})/(${uuid})/(?:source\\.(?:pdf|xlsx|csv)|[A-Za-z0-9_-]{1,60}\\.(?:png|jpg|webp))$`, "i");
const ownerPattern = new RegExp(`^${uuid}$`, "i");
const intentPattern = new RegExp(`^/objects/${CATALOG_IMPORT_PREFIX}/(${uuid})/(${uuid})/publish-(${uuid})\\.intent$`, "i");

/** Where an approval records, before sealing a photo, that this listing id may get one. */
export const publishIntentPath = (ownerId: string, importId: string, listingId: string) =>
  `/objects/${CATALOG_IMPORT_PREFIX}/${ownerId}/${importId}/publish-${listingId}.intent`;
/** The sealed listing photo an approval creates for this listing id (one per attempt, never reused). */
export const catalogPhotoSnapshotPath = (ownerId: string, listingId: string, extension = "png") => `/objects/listing-photos/${ownerId}/sealed-${listingId}.${extension}`;

type Row = typeof catalogImports.$inferSelect;
type Storage = Pick<ObjectStorageService, "listObjectEntityFiles" | "getObjectEntityFile" | "trySetObjectEntityAclPolicy">;
type StoredItem = { imagePath?: string } & Record<string, unknown>;

/** The canonical files a record names (its source and its items' photos), for this owner and import only. */
export function recordedPaths(row: Pick<Row, "id" | "ownerUserId" | "sourceObjectPath" | "items">): string[] {
  const paths = [row.sourceObjectPath, ...((row.items as StoredItem[]) ?? []).map((item) => item.imagePath)];
  return paths.filter((path): path is string => {
    const match = typeof path === "string" ? canonical.exec(path) : null;
    return Boolean(match && match[1] === row.ownerUserId && match[2] === row.id);
  });
}

/** Paths some listing references (must never happen for this prefix; checked anyway before deleting). */
async function referencedByListings(paths: string[]) {
  if (!paths.length) return new Set<string>();
  const list = sql`ARRAY[${sql.join(paths.map((path) => sql`${path}`), sql`, `)}]::text[]`;
  const rows = await db
    .select({ imageUrl: sql<string | null>`${offers.data}->>'imageUrl'`, imageUrls: sql<unknown>`${offers.data}->'imageUrls'` })
    .from(offers)
    .where(sql`(${offers.data}->>'imageUrl') = ANY(${list}) OR (jsonb_typeof(${offers.data}->'imageUrls') = 'array' AND (${offers.data}->'imageUrls') ?| ${list})`);
  const used = new Set<string>();
  for (const row of rows) {
    if (row.imageUrl) used.add(row.imageUrl);
    if (Array.isArray(row.imageUrls)) for (const url of row.imageUrls) if (typeof url === "string") used.add(url);
  }
  return used;
}

async function deletePaths(paths: string[], storage: Storage) {
  const safe = [...new Set(paths.filter((path) => canonical.test(path)))];
  const used = new Set<string>();
  for (let i = 0; i < safe.length; i += 500) for (const path of await referencedByListings(safe.slice(i, i + 500))) used.add(path);
  let deleted = 0;
  let firstError: unknown;
  for (const path of safe) {
    if (used.has(path)) continue;
    try {
      const file = await storage.getObjectEntityFile(path);
      await file.delete({ ignoreNotFound: true });
      deleted++;
    } catch (error) {
      if ((error as { name?: string })?.name === "ObjectNotFoundError") continue;
      firstError ??= error;
    }
  }
  if (firstError) throw new Error(`Catalog import file cleanup failed after deleting ${deleted} file(s).`, { cause: firstError });
  return deleted;
}

/** Items without their working-copy photos (the card then shows no image for them). */
const withoutPhotos = (items: unknown) => ((items as StoredItem[]) ?? []).map(({ imagePath: _drop, photoUrl: _link, sharedFrom: _shared, ...item }) => item);

export type CatalogImportSweepResult = { expired: number; finishedPurged: number; filesDeleted: number; orphansDeleted: number; intentsResolved: number; photosRemoved: number };

export type PublishIntentResult = { resolved: number; photosRemoved: number; skipped: number };

/**
 * Resolves publication intents. For each: if the listing row exists, the photo belongs to it and only
 * the intent goes; otherwise the publication was rolled back (or never committed), so the sealed photo
 * is made private, then removed (unless, defensively, some listing references it), then the intent.
 *
 * `settled`: the caller knows the approval's transaction is over (the event handler, after it). The
 * sweep does not, so it takes the import row with SKIP LOCKED: an approval still running holds that
 * lock, and its intents are left for a later pass.
 */
export async function resolvePublishIntents(paths: string[], storage: Storage = new ObjectStorageService(), { settled = false } = {}): Promise<PublishIntentResult> {
  const result: PublishIntentResult = { resolved: 0, photosRemoved: 0, skipped: 0 };
  let firstError: unknown;
  for (const path of new Set(paths)) {
    const match = intentPattern.exec(path);
    if (!match) continue;
    const [, ownerId, importId, listingId] = match as unknown as [string, string, string, string];
    try {
      const done = await db.transaction(async (tx) => {
        if (!settled) {
          const locked = await tx.execute(sql`SELECT id FROM catalog_imports WHERE id = ${importId} FOR UPDATE SKIP LOCKED`);
          if (!locked.rows.length) {
            const exists = await tx.execute(sql`SELECT 1 FROM catalog_imports WHERE id = ${importId}`);
            if (exists.rows.length) return false; // An approval on this import is running.
          }
        }
        const [listed] = await tx.select({ id: offers.id }).from(offers).where(eq(offers.id, listingId)).limit(1);
        if (!listed) for (const extension of ["png", "jpg", "webp"]) {
          const photo = catalogPhotoSnapshotPath(ownerId, listingId, extension);
          if (!(await referencedByListings([photo])).has(photo)) {
            try {
              await storage.trySetObjectEntityAclPolicy(photo, { owner: ownerId, visibility: "private" });
              const file = await storage.getObjectEntityFile(photo);
              await file.delete({ ignoreNotFound: true });
              result.photosRemoved++;
            } catch (error) {
              if ((error as { name?: string })?.name !== "ObjectNotFoundError") throw error;
            }
          }
        }
        return true;
      });
      if (!done) {
        result.skipped++;
        continue;
      }
      const intent = await storage.getObjectEntityFile(path).catch(() => null);
      await intent?.delete({ ignoreNotFound: true });
      result.resolved++;
    } catch (error) {
      firstError ??= error;
    }
  }
  if (firstError) throw Object.assign(new Error("Some publication intents could not be resolved; the sweep retries.", { cause: firstError }), { result });
  return result;
}

async function resolveStaleIntents(now: Date, storage: Storage, intentMs: number, ownerId?: string) {
  const files = await storage.listObjectEntityFiles(`${CATALOG_IMPORT_PREFIX}/${ownerId ? `${ownerId}/` : ""}`);
  const stale: string[] = [];
  for (const file of files) {
    const match = intentPattern.exec(file.name);
    if (!match || (ownerId && match[1] !== ownerId)) continue;
    const created = intentMs > 0 ? await createdAt(file).catch(() => Number.NaN) : 0;
    // Unknown age is never treated as old (intentMs 0: every intent, for account deletion).
    if (intentMs > 0 && (!Number.isFinite(created) || created > now.getTime() - intentMs)) continue;
    stale.push(file.name);
  }
  return resolvePublishIntents(stale, storage);
}

/** One pass of the retention policy. Safe to run concurrently with merchants and with itself. */
export async function sweepCatalogImports(
  now = new Date(),
  storage: Storage = new ObjectStorageService(),
  limits: typeof CATALOG_IMPORT_RETENTION = CATALOG_IMPORT_RETENTION,
): Promise<CatalogImportSweepResult> {
  const result: CatalogImportSweepResult = { expired: 0, finishedPurged: 0, filesDeleted: 0, orphansDeleted: 0, intentsResolved: 0, photosRemoved: 0 };
  const toDelete: string[] = [];
  let firstError: unknown;

  // 1. Abandoned reviews: close them, then remove their files.
  const reviewCutoff = new Date(now.getTime() - limits.reviewIdleMs);
  const abandoned = await db
    .select({ id: catalogImports.id })
    .from(catalogImports)
    .where(and(eq(catalogImports.status, "REVIEW"), lt(catalogImports.updatedAt, reviewCutoff)))
    .limit(limits.batch);
  for (const { id } of abandoned) {
    const paths = await db.transaction(async (tx) => {
      const [row] = await tx.select().from(catalogImports).where(eq(catalogImports.id, id)).for("update");
      // Re-checked under the lock: a merchant who acted in the meantime keeps the review.
      if (!row || row.status !== "REVIEW" || row.updatedAt >= reviewCutoff) return null;
      await tx
        .update(catalogImports)
        .set({
          status: "DISCARDED",
          revision: row.revision + 1,
          sourceObjectPath: "",
          items: withoutPhotos(row.items) as Row["items"],
          notes: [...((row.notes as unknown[]) ?? []), { code: "EXPIRED" }] as Row["notes"],
          updatedAt: now,
        })
        .where(eq(catalogImports.id, id));
      return recordedPaths(row);
    });
    if (!paths) continue;
    result.expired++;
    toDelete.push(...paths);
  }

  // 2. Finished imports whose working copies are past their time ("" marks files already removed).
  const filesCutoff = new Date(now.getTime() - limits.finishedFilesMs);
  const finished = await db
    .select({ id: catalogImports.id })
    .from(catalogImports)
    .where(and(inArray(catalogImports.status, ["SAVED", "DISCARDED"]), ne(catalogImports.sourceObjectPath, ""), lt(catalogImports.updatedAt, filesCutoff)))
    .limit(limits.batch);
  for (const { id } of finished) {
    const paths = await db.transaction(async (tx) => {
      const [row] = await tx.select().from(catalogImports).where(eq(catalogImports.id, id)).for("update");
      if (!row || row.status === "REVIEW" || row.sourceObjectPath === "" || row.updatedAt >= filesCutoff) return null;
      // updatedAt is left as it was: this is housekeeping, not a change by the merchant.
      await tx.update(catalogImports).set({ sourceObjectPath: "", items: withoutPhotos(row.items) as Row["items"] }).where(eq(catalogImports.id, id));
      return recordedPaths(row);
    });
    if (!paths) continue;
    result.finishedPurged++;
    toDelete.push(...paths);
  }
  try {
    result.filesDeleted = await deletePaths(toDelete, storage);
  } catch (error) {
    firstError ??= error; // The orphan pass of a later sweep removes what is left.
  }

  // 3. Publication intents an approval did not resolve itself (it crashed, or its cleanup failed).
  try {
    const intents = await resolveStaleIntents(now, storage, limits.publishIntentMs);
    result.intentsResolved = intents.resolved;
    result.photosRemoved = intents.photosRemoved;
  } catch (error) {
    const partial = (error as { result?: PublishIntentResult }).result;
    if (partial) {
      result.intentsResolved = partial.resolved;
      result.photosRemoved = partial.photosRemoved;
    }
    firstError ??= error;
  }

  // 4. Orphans: canonical files no record names, older than orphanMs.
  try {
    result.orphansDeleted = await deleteOrphans(now, storage, limits.orphanMs);
  } catch (error) {
    firstError ??= error;
  }
  if (firstError) throw Object.assign(new Error("Catalog import sweep finished with errors; the next sweep retries.", { cause: firstError }), { result });
  return result;
}

async function createdAt(file: ObjectFileLike) {
  const [metadata] = await file.getMetadata();
  const value = (metadata as { timeCreated?: unknown }).timeCreated;
  return value instanceof Date ? value.getTime() : typeof value === "string" ? Date.parse(value) : Number.NaN;
}

async function deleteOrphans(now: Date, storage: Storage, orphanMs: number) {
  const files = await storage.listObjectEntityFiles(`${CATALOG_IMPORT_PREFIX}/`);
  const candidates: Array<{ path: string; importId: string }> = [];
  for (const file of files) {
    const match = canonical.exec(file.name);
    if (!match) continue;
    const created = await createdAt(file).catch(() => Number.NaN);
    // Unknown age is never treated as old.
    if (!Number.isFinite(created) || created > now.getTime() - orphanMs) continue;
    candidates.push({ path: file.name, importId: match[2]! });
  }
  if (!candidates.length) return 0;
  const ids = [...new Set(candidates.map((candidate) => candidate.importId))];
  const named = new Set<string>();
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await db
      .select({ id: catalogImports.id, ownerUserId: catalogImports.ownerUserId, sourceObjectPath: catalogImports.sourceObjectPath, items: catalogImports.items })
      .from(catalogImports)
      .where(inArray(catalogImports.id, ids.slice(i, i + 500)));
    for (const row of rows) for (const path of recordedPaths(row)) named.add(path);
  }
  return deletePaths(candidates.filter((candidate) => !named.has(candidate.path)).map((candidate) => candidate.path), storage);
}

/** Account deletion, inside the closing transaction: the owner's import records go. */
export async function deleteCatalogImportRecordsForOwner(tx: any, ownerId: string) {
  const rows = await tx.delete(catalogImports).where(eq(catalogImports.ownerUserId, ownerId)).returning({ id: catalogImports.id });
  return rows.length as number;
}

/** Account deletion, after commit: every working-copy file under the owner's prefix goes. */
export async function deleteCatalogImportFilesForOwner(ownerId: string, storage: Storage = new ObjectStorageService()) {
  if (!ownerPattern.test(ownerId)) throw new Error("Catalog import cleanup requires a valid account ID.");
  // Intents first (their rolled-back photos go too); the records are already gone, so none is locked.
  await resolveStaleIntents(new Date(), storage, 0, ownerId);
  const files = await storage.listObjectEntityFiles(`${CATALOG_IMPORT_PREFIX}/${ownerId}/`);
  return deletePaths(
    files.map((file) => file.name).filter((path) => canonical.exec(path)?.[1] === ownerId),
    storage,
  );
}

export function startCatalogImportSweep({
  intervalMs = CATALOG_IMPORT_RETENTION.sweepIntervalMs,
  onResult = () => undefined,
  onError = () => undefined,
}: { intervalMs?: number; onResult?: (result: CatalogImportSweepResult) => void; onError?: (error: unknown) => void } = {}) {
  let running = false;
  const sweep = () => {
    if (running) return;
    running = true;
    void sweepCatalogImports()
      .then(onResult)
      .catch(onError)
      .finally(() => {
        running = false;
      });
  };
  const timer = setInterval(sweep, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
