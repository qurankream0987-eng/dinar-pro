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
  sweepIntervalMs: HOUR,
  batch: 200,
} as const;

export const CATALOG_IMPORT_PREFIX = "catalog-imports";
const uuid = "[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}";
const canonical = new RegExp(`^/objects/${CATALOG_IMPORT_PREFIX}/(${uuid})/(${uuid})/(?:source\\.pdf|[A-Za-z0-9_-]{1,40}\\.png)$`, "i");
const ownerPattern = new RegExp(`^${uuid}$`, "i");

type Row = typeof catalogImports.$inferSelect;
type Storage = Pick<ObjectStorageService, "listObjectEntityFiles" | "getObjectEntityFile">;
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
const withoutPhotos = (items: unknown) => ((items as StoredItem[]) ?? []).map(({ imagePath: _drop, ...item }) => item);

export type CatalogImportSweepResult = { expired: number; finishedPurged: number; filesDeleted: number; orphansDeleted: number };

/** One pass of the retention policy. Safe to run concurrently with merchants and with itself. */
export async function sweepCatalogImports(
  now = new Date(),
  storage: Storage = new ObjectStorageService(),
  limits: typeof CATALOG_IMPORT_RETENTION = CATALOG_IMPORT_RETENTION,
): Promise<CatalogImportSweepResult> {
  const result: CatalogImportSweepResult = { expired: 0, finishedPurged: 0, filesDeleted: 0, orphansDeleted: 0 };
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

  // 3. Orphans: canonical files no record names, older than orphanMs.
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
