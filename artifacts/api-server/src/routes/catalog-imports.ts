/**
 * PDF-to-Product-Catalog routes (docs/catalog-import/PDF-CATALOG-IMPORT-DESIGN-AR.md).
 * Owner-only: every read and write is scoped to the signed-in merchant and their market; another
 * merchant's import answers 404. The PDF arrives as the raw request body (≤ 10 MB).
 */
import express, { Router, type IRouter } from "express";
import { requireAuth } from "../lib/auth";
import { marketFor } from "../lib/markets";
import { consumeRateLimit } from "../lib/auth-rate-limiter";
import { CATALOG_IMPORT_MAX_BYTES, SHEET_IMPORT_TYPES } from "@workspace/api-zod/catalog-import";
import { PHOTO_LIMITS, PHOTO_TYPES, ZIP_TYPE } from "../lib/catalog-import/photos";
import {
  addCatalogPhotos,
  applyCatalogImportEvent,
  catalogImportItemImage,
  createCatalogImport,
  getCatalogImport,
} from "../lib/catalog-import/service";
import { sheetTemplate } from "../lib/catalog-import/sheet-template";
import { catalogImportEnabled, sheetImportEnabled, sheetPhotosEnabled, sheetTemplateEnabled } from "../lib/catalog-import/flag";

const router: IRouter = Router();
/** The kind a request's body is declared as; a price-list file only while DINAR_SHEET_IMPORT is on. */
function catalogFileType(header: string | undefined): "PDF" | "XLSX" | "CSV" | "ZIP" | undefined {
  const type = header?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (type === "application/pdf") return "PDF";
  if (type === ZIP_TYPE) return sheetPhotosEnabled() ? "ZIP" : undefined;
  const at = SHEET_IMPORT_TYPES.indexOf(type as (typeof SHEET_IMPORT_TYPES)[number]);
  return at < 0 || !sheetImportEnabled() ? undefined : at === 0 ? "XLSX" : "CSV";
}
// G-13: every catalog-import route is 404 while DINAR_CATALOG_IMPORT is off (the default in 1.0).
router.use((req, res, next) => {
  if (req.path.startsWith("/catalog-imports") && !catalogImportEnabled()) { res.status(404).json({ error: "Not found" }); return; }
  next();
});

router.post(
  "/catalog-imports",
  requireAuth,
  // The rate limit is checked before the body (up to 10 MB) is read.
  async (req, res, next) => {
    const limited = await consumeRateLimit([{ scope: "catalog-import-actor", value: req.actor!.id }], 3600, 20);
    if (!limited) return next();
    res.setHeader("Retry-After", String(limited.retryAfterSeconds));
    res.status(429).json({ error: "أرسلت ملفات كثيرة خلال ساعة. حاول لاحقًا.", code: "CATALOG_RATE_LIMITED" });
  },
  express.raw({ type: (req) => catalogFileType(req.headers["content-type"]) === "ZIP", limit: PHOTO_LIMITS.zipBytes + 1 }),
  express.raw({ type: (req) => catalogFileType(req.headers["content-type"]) !== undefined, limit: CATALOG_IMPORT_MAX_BYTES + 1 }),
  async (req, res) => {
    const market = await marketFor(req);
    const rawName = req.get("X-File-Name");
    let fileName = "catalog.pdf";
    try {
      if (rawName) fileName = decodeURIComponent(rawName);
    } catch {
      /* keep the default name */
    }
    const conversationId = typeof req.query.conversationId === "string" && req.query.conversationId ? req.query.conversationId.slice(0, 64) : undefined;
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const { view, created } = await createCatalogImport({ ownerId: req.actor!.id, market, conversationId, fileName, bytes, kind: catalogFileType(req.get("content-type")) ?? "PDF" });
    res.status(created ? 201 : 200).json(view);
  },
);

/** The ready price-list file, with the reader's own market currency in its heading (DINAR_SHEET_TEMPLATE). */
router.get("/catalog-imports/template", requireAuth, async (req, res) => {
  if (!sheetTemplateEnabled()) { res.status(404).json({ error: "Not found" }); return; }
  const market = await marketFor(req);
  res.setHeader("Content-Type", SHEET_IMPORT_TYPES[0]);
  res.setHeader("Content-Disposition", "attachment; filename=\"jassim-products.xlsx\"");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.send(sheetTemplate(market.currencyCode));
});

router.get("/catalog-imports/:id", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  res.json(await getCatalogImport({ id: String(req.params.id), ownerId: req.actor!.id, market }));
});

router.get("/catalog-imports/:id/items/:itemId/image", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  const { bytes, type } = await catalogImportItemImage({ id: String(req.params.id), itemId: String(req.params.itemId), ownerId: req.actor!.id, market });
  res.setHeader("Content-Type", type);
  res.setHeader("Cache-Control", "private, max-age=300");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.send(bytes);
});

// Photos for a file under review: a ZIP, or one photo at a time (DINAR_SHEET_PHOTOS).
router.post(
  "/catalog-imports/:id/photos",
  requireAuth,
  async (req, res, next) => {
    if (!sheetPhotosEnabled()) { res.status(404).json({ error: "Not found" }); return; }
    const limited = await consumeRateLimit([{ scope: "catalog-photo-actor", value: req.actor!.id }], 3600, 600);
    if (!limited) return next();
    res.setHeader("Retry-After", String(limited.retryAfterSeconds));
    res.status(429).json({ error: "أرسلت صورًا كثيرة خلال ساعة. حاول لاحقًا.", code: "CATALOG_RATE_LIMITED" });
  },
  express.raw({ type: ZIP_TYPE, limit: PHOTO_LIMITS.zipBytes + 1 }),
  express.raw({ type: Object.keys(PHOTO_TYPES), limit: PHOTO_LIMITS.photoBytes + 1 }),
  async (req, res) => {
    const market = await marketFor(req);
    let fileName = "";
    try {
      fileName = decodeURIComponent(req.get("X-File-Name") ?? "").slice(0, 200);
    } catch {
      /* no usable name */
    }
    const text = (value: unknown, pattern: RegExp) => (typeof value === "string" && pattern.test(value) ? value : undefined);
    res.json(
      await addCatalogPhotos({
        id: String(req.params.id),
        ownerId: req.actor!.id,
        market,
        bytes: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
        type: req.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "",
        fileName,
        itemId: text(req.query.itemId, /^[\w-]{1,40}$/),
        code: text(req.query.code, /^\d{8,14}$/),
        analyzer: req.app.locals.visualAnalyzer,
      }),
    );
  },
);

router.post("/catalog-imports/:id/events", requireAuth, async (req, res) => {
  const market = await marketFor(req);
  res.json(await applyCatalogImportEvent({ id: String(req.params.id), ownerId: req.actor!.id, market, event: req.body }));
});

export default router;
