/**
 * «جاسم يقرأ PDF» (DINAR_PDF_READ, off by default; 404 while off). The PDF arrives as the raw body
 * (≤ 10 MB) for the signed-in user's own conversation. It is read with no model and kept on the
 * user's message; questions about it go through the normal conversation turn. When the user asks to
 * put the file's products up for sale and the catalog import is on, the existing import takes it.
 */
import express, { Router, type IRouter } from "express";
import { requireAuth } from "../lib/auth";
import { marketFor } from "../lib/markets";
import { consumeRateLimit } from "../lib/auth-rate-limiter";
import { aiPlanFor } from "../lib/business";
import { catalogImportEnabled } from "../lib/catalog-import/flag";
import { createCatalogImport } from "../lib/catalog-import/service";
import { PDF_LIMITS } from "../lib/catalog-import/pdf-reader";
import { cvAttachEnabled, cvReplyText, readCv, saysCv } from "../lib/cv-reading";
import { ensureOwnProfile, updateOwnProfile } from "../lib/employment";
import { documentReplyText, pdfReadEnabled, pdfReadLimit, readDocument, storeDocument, wantsCatalogImport } from "../lib/pdf-read/document";

const router: IRouter = Router();
const PATH = /^\/ai\/conversations\/[^/]+\/documents$/u;
router.use((req, res, next) => {
  if (PATH.test(req.path) && !pdfReadEnabled()) { res.status(404).json({ error: "Not found" }); return; }
  next();
});

const decoded = (value: string | undefined, fallback: string, max: number) => {
  if (!value) return fallback;
  try {
    return decodeURIComponent(value).normalize("NFKC").replace(/[\u0000-\u001f\u007f/\\]+/gu, " ").trim().slice(0, max) || fallback;
  } catch {
    return fallback;
  }
};

router.post(
  "/ai/conversations/:id/documents",
  requireAuth,
  // The plan's daily number of files is checked before the body (up to 10 MB) is read.
  async (req, res, next) => {
    const market = await marketFor(req);
    const { tier } = await aiPlanFor(req.actor!.id, market);
    const limit = pdfReadLimit(tier);
    if (limit.filesPerDay < 1) { res.status(403).json({ error: "قراءة ملفات PDF غير متاحة في باقتك.", code: "PDF_READ_NOT_IN_PLAN" }); return; }
    const limited = await consumeRateLimit([{ scope: "pdf-read-day", value: req.actor!.id }], 86_400, limit.filesPerDay);
    if (limited) {
      res.setHeader("Retry-After", String(limited.retryAfterSeconds));
      res.status(429).json({ error: `قرأت لك اليوم ${limit.filesPerDay} ${limit.filesPerDay === 1 ? "ملفًا" : "ملفات"}، وهذا حد باقتك. أرسل الملف غدًا، أو اشترك في باقة أعلى لقراءة ملفات أكثر.`, code: "PDF_READ_DAILY_LIMIT" });
      return;
    }
    res.locals.pdfReadLimit = limit;
    res.locals.market = market;
    next();
  },
  express.raw({ type: "application/pdf", limit: PDF_LIMITS.maxBytes + 1 }),
  async (req, res) => {
    const market = res.locals.market as Awaited<ReturnType<typeof marketFor>>;
    const conversationId = String(req.params.id).slice(0, 64);
    const fileName = decoded(req.get("X-File-Name"), "document.pdf", 200);
    const note = decoded(req.get("X-User-Text"), "", 500);
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    // «انشر منتجات الملف»: the existing catalog import reads it into products for review.
    if (catalogImportEnabled() && note && wantsCatalogImport(note)) {
      const { view } = await createCatalogImport({ ownerId: req.actor!.id, market, conversationId, fileName, bytes });
      res.status(201).json({ mode: "CATALOG", importId: view.id });
      return;
    }
    const document = await readDocument(bytes, fileName, res.locals.pdfReadLimit);
    // cv-reading.ts: a CV the person sends fills their own job profile (private unless they show it).
    if (cvAttachEnabled() && saysCv(note, fileName)) {
      const reading = readCv(document.pages.map((page) => page.text).join("\n"));
      const profile = reading.read.length ? await updateOwnProfile(req.actor!.id, market, reading.changes) : await ensureOwnProfile(req.actor!.id, market);
      const written = await storeDocument({ conversationId, ownerId: req.actor!.id, marketId: market.id, document, reply: cvReplyText(reading, profile.visibility === "DISCOVERABLE") });
      res.status(201).json({ mode: "CV", pageCount: document.pageCount, messages: written });
      return;
    }
    const written = await storeDocument({ conversationId, ownerId: req.actor!.id, marketId: market.id, document, reply: documentReplyText(document, catalogImportEnabled()) });
    res.status(201).json({ mode: "DOCUMENT", pageCount: document.pageCount, messages: written });
  },
);

export default router;
