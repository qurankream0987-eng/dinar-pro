/**
 * Catalog PDF/OCR routes: upload a merchant price list, review the extracted draft, and read the
 * approved Smart Catalog Contract. No listing is created here — publication stays with the existing
 * seller/listing authority, and the card engine stays the only card builder.
 *
 * Superseded (owner decision 2026-12-19, one PDF path): catalog import (`lib/catalog-import`) now
 * reads scanned pages through the same OCR port and layout. This route is kept until its callers
 * move to catalog import, then removed; do not add features here.
 */
import express, { Router } from "express";
import { and, desc, eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { catalogDocuments, catalogDrafts, db } from "@workspace/db";
import { requireAuth } from "../lib/auth";
import { marketFor } from "../lib/markets";
import { createCatalogDraft, draftSummary, reviewCatalogDraft, type CatalogDraft } from "../catalog/catalog-draft";
import { extractPdfCatalog, MAX_PDF_BYTES } from "../catalog/pdf-intake";
import { toSmartCatalogContract } from "../catalog/smart-catalog-contract";

const router = Router();

/** Same shape as the product-options switch: on in development, off in production unless asked. */
export function catalogPdfEnabled(env: NodeJS.ProcessEnv = process.env) {
  if (env.DINAR_CATALOG_PDF === "true") return true;
  if (env.DINAR_CATALOG_PDF === "false") return false;
  return env.NODE_ENV !== "production";
}

const gate = (_req: unknown, _res: unknown, next: (error?: unknown) => void) => {
  if (!catalogPdfEnabled()) {
    next(Object.assign(new Error("استيراد كتالوج PDF غير مفعّل في هذه البيئة."), { status: 404, code: "CATALOG_PDF_DISABLED" }));
    return;
  }
  next();
};

const ReviewBody = z.discriminatedUnion("action", [
  z.object({ action: z.literal("APPROVE_ITEM"), revision: z.number().int().min(1), itemId: z.string().min(1).max(80) }).strict(),
  z.object({ action: z.literal("REJECT_ITEM"), revision: z.number().int().min(1), itemId: z.string().min(1).max(80) }).strict(),
  z.object({ action: z.literal("RESET_ITEM"), revision: z.number().int().min(1), itemId: z.string().min(1).max(80) }).strict(),
  z.object({
    action: z.literal("EDIT_ITEM"),
    revision: z.number().int().min(1),
    itemId: z.string().min(1).max(80),
    patch: z.object({
      title: z.string().trim().min(1).max(120).optional(),
      priceMinor: z.number().int().min(0).nullable().optional(),
      currency: z.string().regex(/^[A-Z]{3}$/).nullable().optional(),
    }).strict(),
  }).strict(),
  z.object({
    action: z.literal("DROP_VALUE"),
    revision: z.number().int().min(1),
    itemId: z.string().min(1).max(80),
    groupId: z.string().min(1).max(80),
    valueId: z.string().min(1).max(80),
  }).strict(),
  z.object({ action: z.literal("APPROVE_ALL"), revision: z.number().int().min(1) }).strict(),
  z.object({ action: z.literal("REJECT_ALL"), revision: z.number().int().min(1) }).strict(),
]);

const documentView = (row: typeof catalogDocuments.$inferSelect) => ({
  id: row.id,
  fileName: row.fileName,
  byteSize: row.byteSize,
  sha256: row.sha256,
  pageCount: row.pageCount,
  sourceKind: row.sourceKind,
  engine: row.engine,
  extraction: row.extraction,
  createdAt: row.createdAt.toISOString(),
});

const draftView = (row: typeof catalogDrafts.$inferSelect) => {
  const draft = row.draft as unknown as CatalogDraft;
  return {
    id: row.id,
    documentId: row.documentId,
    revision: row.revision,
    status: row.status,
    currency: row.currency,
    summary: draftSummary({ ...draft, revision: row.revision, status: row.status as CatalogDraft["status"] }),
    items: draft.items,
    warnings: draft.warnings,
    source: draft.source,
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
  };
};

async function ownedDraft(id: string, ownerUserId: string) {
  const [row] = await db
    .select()
    .from(catalogDrafts)
    .where(and(eq(catalogDrafts.id, id), eq(catalogDrafts.ownerUserId, ownerUserId)))
    .limit(1);
  if (!row) throw Object.assign(new Error("المسودة غير موجودة."), { status: 404, code: "DRAFT_NOT_FOUND" });
  return row;
}

router.post(
  "/catalog/documents",
  requireAuth,
  gate,
  express.raw({ type: ["application/pdf", "application/octet-stream"], limit: MAX_PDF_BYTES + 1024 }),
  async (req, res) => {
    const bytes = Buffer.isBuffer(req.body) ? new Uint8Array(req.body) : undefined;
    if (!bytes) throw Object.assign(new Error("أرسل ملف PDF خامًا بنوع application/pdf."), { status: 415, code: "NOT_A_PDF" });
    // HTTP headers are not UTF-8: the client sends the name percent-encoded when it is Arabic.
    const rawName = String(req.headers["x-file-name"] ?? "catalog.pdf");
    let decodedName = rawName;
    try { decodedName = decodeURIComponent(rawName); } catch { decodedName = rawName; }
    const fileName = decodedName.replace(/[\u0000-\u001f\u007f]/g, "").slice(0, 200) || "catalog.pdf";
    const market = await marketFor(req);
    const extraction = await extractPdfCatalog({ bytes });
    const documentId = randomUUID();
    const draftId = randomUUID();
    const draft = createCatalogDraft({
      id: draftId,
      documentId,
      extraction: extraction.catalog,
      source: { kind: extraction.documentKind === "MIXED" ? "OCR" : extraction.documentKind, pages: extraction.validation.pages, engine: extraction.engine },
    });
    await db.transaction(async (tx) => {
      await tx.insert(catalogDocuments).values({
        id: documentId,
        ownerUserId: req.actor!.id,
        marketId: market.id,
        fileName,
        byteSize: extraction.validation.byteSize,
        sha256: extraction.validation.sha256,
        pageCount: extraction.validation.pages,
        sourceKind: extraction.documentKind,
        engine: extraction.engine,
        extraction: {
          currency: extraction.catalog.currency,
          warnings: extraction.catalog.warnings,
          stats: extraction.catalog.stats,
          tables: extraction.catalog.tables,
          products: extraction.catalog.products,
          ocr: extraction.ocr,
        },
      });
      await tx.insert(catalogDrafts).values({
        id: draftId,
        documentId,
        ownerUserId: req.actor!.id,
        marketId: market.id,
        revision: 1,
        status: draft.status,
        currency: draft.currency,
        draft: draft as unknown as Record<string, unknown>,
      });
    });
    res.status(201).json({
      document: { id: documentId, fileName, pageCount: extraction.validation.pages, sourceKind: extraction.documentKind, engine: extraction.engine, sha256: extraction.validation.sha256 },
      draft: { id: draftId, revision: 1, status: draft.status, summary: draftSummary(draft), warnings: draft.warnings, items: draft.items },
      extraction: { tables: extraction.catalog.tables, stats: extraction.catalog.stats, ocr: extraction.ocr },
    });
  },
);

router.get("/catalog/documents", requireAuth, gate, async (req, res) => {
  const rows = await db
    .select()
    .from(catalogDocuments)
    .where(eq(catalogDocuments.ownerUserId, req.actor!.id))
    .orderBy(desc(catalogDocuments.createdAt))
    .limit(20);
  res.json(rows.map(documentView));
});

router.get("/catalog/drafts/:id", requireAuth, gate, async (req, res) => {
  res.json(draftView(await ownedDraft(String(req.params.id), req.actor!.id)));
});

router.post("/catalog/drafts/:id/review", requireAuth, gate, async (req, res) => {
  const body = ReviewBody.parse(req.body);
  const row = await ownedDraft(String(req.params.id), req.actor!.id);
  const draft = row.draft as unknown as CatalogDraft;
  const result = reviewCatalogDraft({ ...draft, revision: row.revision, status: row.status as CatalogDraft["status"] }, body);
  if (!result.ok) {
    res.status(result.code === "STALE_REVISION" ? 409 : 422).json({ error: result.message, code: result.code });
    return;
  }
  const updatedAt = new Date();
  await db
    .update(catalogDrafts)
    .set({
      draft: result.draft as unknown as Record<string, unknown>,
      revision: result.draft.revision,
      status: result.draft.status,
      currency: result.draft.currency,
      decidedAt: result.draft.decidedAt ? new Date(result.draft.decidedAt) : null,
      updatedAt,
    })
    .where(and(eq(catalogDrafts.id, row.id), eq(catalogDrafts.revision, row.revision)));
  res.json({ ...draftView({ ...row, revision: result.draft.revision, status: result.draft.status, draft: result.draft as unknown as Record<string, unknown>, updatedAt }), changed: result.changed });
});

router.get("/catalog/drafts/:id/contract", requireAuth, gate, async (req, res) => {
  const row = await ownedDraft(String(req.params.id), req.actor!.id);
  const draft = row.draft as unknown as CatalogDraft;
  const result = toSmartCatalogContract({ ...draft, revision: row.revision, status: row.status as CatalogDraft["status"] });
  if (!result.ok) {
    res.status(409).json({ error: result.message, code: result.code, itemIds: result.itemIds });
    return;
  }
  res.json(result.contract);
});

export default router;
