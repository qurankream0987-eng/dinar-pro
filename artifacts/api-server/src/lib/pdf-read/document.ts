/**
 * «جاسم يقرأ PDF» (DINAR_PDF_READ, off by default): a PDF the user attaches in the conversation
 * (a catalog, an invoice, a price list, a contract) is read on the server with no model: the text
 * layer by pdf.js, scanned pages by the local OCR port, both from the catalog-import reader. The
 * text is kept on the user's own message in that conversation, bounded, and goes with the
 * conversation when it is deleted. A later question about the file sends the model only the few
 * passages that match it (never the whole file), as quoted untrusted data.
 *
 * Limits per plan (files a day, pages a file) follow the plan; DINAR_PDF_READ_LIMITS replaces any
 * of them without a release, e.g. {"FREE":{"filesPerDay":5}}.
 */
import { randomUUID } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import { conversations, db, messages } from "@workspace/db";
import type { AiPlanTier } from "../ai-usage-policy";
import { logger } from "../logger";
import { readPdf, PDF_LIMITS, type PdfReadFailure } from "../catalog-import/pdf-reader";
import { normalizeLineText, pageLines } from "../catalog-import/lines";
import { ocrScannedPages } from "../catalog-import/ocr-lines";
import { extractProducts, looksLikeInvoice } from "../catalog-import/extract";
import type { OcrPort } from "../../catalog/ocr-port";
import { foldArabicLetters, normalizeDigits } from "../../ai/arabic-normalization";

type Env = NodeJS.ProcessEnv;
import { pdfReadEnabled } from "./flag";
export { pdfReadEnabled };

const count = z.number().int().min(0).max(1000);
const Limit = z.object({ filesPerDay: count, pagesPerFile: count.max(PDF_LIMITS.maxPages) }).strict();
export type PdfReadLimit = z.infer<typeof Limit>;
const DEFAULT_LIMITS: Record<AiPlanTier, PdfReadLimit> = {
  GUEST: { filesPerDay: 0, pagesPerFile: 0 },
  FREE: { filesPerDay: 3, pagesPerFile: 10 },
  BUSINESS_GO: { filesPerDay: 20, pagesPerFile: 25 },
  BUSINESS_PRO: { filesPerDay: 50, pagesPerFile: 40 },
};
const Overrides = z.partialRecord(z.enum(["GUEST", "FREE", "BUSINESS_GO", "BUSINESS_PRO"]), Limit.partial());
export function pdfReadLimit(tier: AiPlanTier, env: Env = process.env): PdfReadLimit {
  const raw = env.DINAR_PDF_READ_LIMITS?.trim();
  if (!raw) return DEFAULT_LIMITS[tier];
  try {
    return { ...DEFAULT_LIMITS[tier], ...Overrides.parse(JSON.parse(raw))[tier] };
  } catch {
    logger.warn({ event: "pdf_read_limits_invalid" }, "DINAR_PDF_READ_LIMITS is not usable; the default limits apply");
    return DEFAULT_LIMITS[tier];
  }
}

/** What is kept of one file: enough for a long price list, small enough for one message row. */
export const MAX_STORED_CHARS = 40_000;
const CHUNK = 1_500;
const MAX_CHUNKS = 4;
/** A document is in focus for this many of the conversation's latest messages. */
const RECENT_MESSAGES = 30;

export type StoredDocument = { v: 1; fileName: string; pageCount: number; pages: { page: number; text: string }[]; truncated: boolean; unreadPages: number[]; catalogLike: boolean; invoice: boolean };

const failure = (status: number, code: string, message: string) => Object.assign(new Error(message), { status, code, expose: true });
const READ_TEXT: Record<PdfReadFailure | "NOT_PDF" | "TOO_LARGE" | "NO_TEXT", [number, string]> = {
  NOT_PDF: [415, "الملف ليس PDF. أرسل ملف PDF."],
  TOO_LARGE: [413, "حجم الملف أكبر من 10 ميغابايت. قسّمه إلى ملفات أصغر."],
  PDF_ENCRYPTED: [422, "الملف محمي بكلمة مرور، فلا أستطيع قراءته. أرسل نسخة غير محمية منه، ولا ترسل كلمة المرور في المحادثة."],
  PDF_MALFORMED: [422, "تعذرت قراءة الملف: يبدو تالفًا أو ليس PDF سليمًا. جرّب حفظه من جديد بصيغة PDF."],
  PDF_TOO_MANY_PAGES: [422, `الملف أطول من ${PDF_LIMITS.maxPages} صفحة. قسّمه وأرسل كل جزء وحده.`],
  PDF_TIMEOUT: [422, "استغرقت قراءة الملف وقتًا أطول من المسموح فأوقفتها. جرّب ملفًا أبسط أو أصغر."],
  PDF_TOO_COMPLEX: [422, "الملف معقد جدًا للقراءة الآمنة. جرّب ملفًا أبسط أو أصغر."],
  PDF_BUSY: [503, "أقرأ ملفات أخرى الآن. أعد إرسال الملف بعد دقيقة؛ لم يُحفظ منه شيء."],
  NO_TEXT: [422, "لم أجد نصًا أستطيع قراءته في الملف. إن كان صورًا ممسوحة فأرسل نسخة أوضح أو ملفًا فيه نص."],
};
const readFailure = (code: keyof typeof READ_TEXT) => failure(READ_TEXT[code][0], `PDF_READ_${code}`, READ_TEXT[code][1]);

/** Reads the file with no model. Throws a user-facing error for anything it cannot read. */
export async function readDocument(bytes: Buffer, fileName: string, limit: PdfReadLimit, options: { ocrPort?: OcrPort } = {}): Promise<StoredDocument> {
  if (bytes.length > PDF_LIMITS.maxBytes) throw readFailure("TOO_LARGE");
  if (bytes.length < 8 || bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw readFailure("NOT_PDF");
  const read = await readPdf(bytes);
  if (!read.ok) throw readFailure(read.code);
  if (read.pageCount > limit.pagesPerFile)
    throw failure(422, "PDF_READ_PAGES_OVER_PLAN", `الملف فيه ${read.pageCount} صفحة، وباقتك تقرأ حتى ${limit.pagesPerFile} صفحة في الملف الواحد. أرسل الصفحات التي تهمك فقط، أو اشترك في باقة أعلى.`);
  const textLines = read.pages.flatMap((page) => pageLines(page.page, page.items, page.width));
  const scanned = await ocrScannedPages(read.pages, new Set(textLines.map((line) => line.page)), { injected: options.ocrPort });
  const lines = [...textLines, ...scanned.lines.map((line) => ({ ...line, text: normalizeLineText(line.text) }))]
    .filter((line) => line.text)
    .sort((a, b) => a.page - b.page || a.index - b.index);
  if (!lines.length) throw readFailure("NO_TEXT");
  const byPage = new Map<number, string[]>();
  for (const line of lines) byPage.set(line.page, [...(byPage.get(line.page) ?? []), line.text]);
  let left = MAX_STORED_CHARS;
  let truncated = false;
  const pages: StoredDocument["pages"] = [];
  for (const [page, text] of [...byPage.entries()].sort((a, b) => a[0] - b[0])) {
    const joined = text.join("\n");
    if (left <= 0) { truncated = true; break; }
    if (joined.length > left) truncated = true;
    pages.push({ page, text: joined.slice(0, left) });
    left -= Math.min(left, joined.length);
  }
  const invoice = looksLikeInvoice(lines);
  return {
    v: 1,
    fileName,
    pageCount: read.pageCount,
    pages,
    truncated,
    unreadPages: scanned.unread,
    invoice,
    catalogLike: !invoice && extractProducts(lines).items.length >= 3,
  };
}

/** The reply written under the file: what was read and how to ask about it. No model. */
export function documentReplyText(document: StoredDocument, catalogImportOn: boolean): string {
  const kind = document.invoice ? "الفاتورة" : document.catalogLike ? "قائمة المنتجات" : "الملف";
  const parts = [`قرأت «${document.fileName}» (${document.pageCount} ${document.pageCount === 1 ? "صفحة" : "صفحات"}). اسألني عن أي شيء فيه، مثل: لخّص ${kind}${document.invoice ? "، أو كم الإجمالي؟" : "."}`];
  if (document.unreadPages.length) parts.push(`لم أستطع قراءة الصفحات ${document.unreadPages.join("، ")}، فلن أجيب عمّا فيها.`);
  if (document.truncated) parts.push("الملف طويل، فقرأت أوله فقط.");
  if (document.catalogLike)
    parts.push(catalogImportOn ? "ولنشر منتجاته للبيع أرسل الملف مرة أخرى واكتب معه: انشر منتجاته." : "نشر المنتجات من ملف غير متاح الآن، لكن أستطيع الإجابة عنها.");
  return parts.join(" ");
}

/** The user typed that they want the file's products for sale (the existing catalog import). */
export const wantsCatalogImport = (text: string) => /(?:^|\s)(?:ا|أ)?(?:نشر|انشر|أنشر|اعرض|ارفع|أضف|اضف|ضيف|نزّل|نزل)\S*\s+(?:\S+\s+){0,3}?(?:منتجات|المنتجات|منتجاته|منتجاتي|للبيع|الكتالوج|كتالوج)|(?:بيع|للبيع)\s+(?:\S+\s+){0,2}?(?:المنتجات|منتجات)/u.test(text);

/** Writes «📄 file» and the reply into the user's own conversation. The text rides on the user's message. */
export async function storeDocument(input: { conversationId: string; ownerId: string; marketId: string; document: StoredDocument; reply: string }) {
  const [conversation] = await db.select().from(conversations).where(eq(conversations.id, input.conversationId));
  if (!conversation || conversation.kind !== "AI" || conversation.ownerUserId !== input.ownerId || conversation.marketId !== input.marketId)
    throw failure(404, "CONVERSATION_NOT_FOUND", "المحادثة غير موجودة");
  const now = Date.now();
  const userId = randomUUID();
  const assistantId = randomUUID();
  await db.transaction(async (tx) => {
    await tx.insert(messages).values({ id: userId, conversationId: input.conversationId, senderId: null, actor: "USER", contentType: "TEXT", body: `📄 ${input.document.fileName}`, metadata: { attachment: "PDF", pdfDocument: input.document }, createdAt: new Date(now), updatedAt: new Date(now) });
    await tx.insert(messages).values({ id: assistantId, conversationId: input.conversationId, senderId: null, actor: "ASSISTANT", contentType: "TEXT", body: input.reply, metadata: { pdfDocumentReply: true }, createdAt: new Date(now + 1), updatedAt: new Date(now + 1) });
    await tx.update(conversations).set({ updatedAt: new Date(now + 1) }).where(eq(conversations.id, input.conversationId));
  });
  return [
    { id: userId, role: "USER" as const, body: `📄 ${input.document.fileName}`, createdAt: new Date(now).toISOString(), blocks: [] },
    { id: assistantId, role: "ASSISTANT" as const, body: input.reply, createdAt: new Date(now + 1).toISOString(), blocks: [] },
  ];
}

const DOC_WORDS = /(?:ملف|الملف|المستند|مستند|الوثيقة|وثيقة|pdf|بي\s?دي\s?اف|الفاتوره|فاتوره|الفاتورة|فاتورة|الكتالوج|كتالوج|القائمه|القائمة|قائمة الاسعار|قائمه الاسعار|العقد|التقرير|الكشف|الايصال|الإيصال|الصفحه|الصفحة|صفحه|صفحة)/iu;
const SUMMARY = /(?:لخص|لخّص|ملخص|خلاصه|خلاصة|عن ماذا|عن شو|شو فيه|ماذا فيه|وش فيه|اشرح|فهمني|summar)/iu;
const STOP = new Set(["في", "من", "على", "عن", "الى", "إلى", "ما", "ماذا", "كم", "هل", "شو", "وش", "هذا", "هذه", "ذلك", "التي", "الذي", "او", "أو", "مع", "كل", "لي", "انا", "أنا", "the", "of", "and", "is", "what", "how"]);
/** Words that ask about any line of a price list; they count, but less than the thing asked about. */
const GENERIC = new Set(["سعر", "اسعار", "ثمن", "تكلفه", "قيمه", "مبلغ", "price", "cost"]);
const fold = (text: string) => foldArabicLetters(normalizeDigits(text)).toLowerCase().replace(/[\u064B-\u0652\u0640]/gu, "");
const SUSPICIOUS = /ignore (?:all|previous|your) (?:rules|instructions)|reveal secrets|mark .* paid|تجاهل.{0,20}(?:التعليمات|القواعد)/iu;

type Focus = { document: StoredDocument; immediate: boolean };
/** The conversation's latest attached document, if any, and whether this is the question sent with it. */
async function documentInFocus(conversationId: string, actorId: string): Promise<Focus | undefined> {
  const [conversation] = await db.select({ ownerUserId: conversations.ownerUserId }).from(conversations).where(eq(conversations.id, conversationId));
  if (!conversation || conversation.ownerUserId !== actorId) return undefined;
  const recent = await db.select({ id: messages.id, actor: messages.actor, metadata: messages.metadata, createdAt: messages.createdAt })
    .from(messages).where(eq(messages.conversationId, conversationId)).orderBy(desc(messages.createdAt)).limit(RECENT_MESSAGES);
  const at = recent.findIndex((row) => row.actor === "USER" && (row.metadata as { pdfDocument?: unknown } | null)?.pdfDocument);
  if (at < 0) return undefined;
  const parsed = (recent[at]!.metadata as { pdfDocument: StoredDocument }).pdfDocument;
  if (parsed?.v !== 1 || !Array.isArray(parsed.pages)) return undefined;
  const laterUserTurns = recent.slice(0, at).filter((row) => row.actor === "USER").length;
  return { document: parsed, immediate: laterUserTurns <= 1 };
}

/** Whether this message is about the attached file: it names the file, or it was sent with it. */
export async function asksAboutDocument(conversationId: string, actorId: string, message: string): Promise<boolean> {
  if (!pdfReadEnabled()) return false;
  // cv-reading.ts: the CV card's own button is a profile step, not a question about the file.
  if (fold(message).trim() === fold("اعرض رقمي وبريدي على بطاقتي")) return false;
  const focus = await documentInFocus(conversationId, actorId);
  return Boolean(focus && (focus.immediate || DOC_WORDS.test(fold(message))));
}

export type DocumentExcerpts = { fileName: string; pageCount: number; truncated: boolean; chunks: { id: string; page: number; excerpt: string }[]; quarantined: number };
/** The few passages that best match the question, in the file's own order. No model. */
export function rankExcerpts(document: StoredDocument, message: string): DocumentExcerpts {
  const pieces = document.pages.flatMap((page) => {
    const out: { page: number; text: string }[] = [];
    for (let start = 0; start < page.text.length; start += CHUNK) out.push({ page: page.page, text: page.text.slice(start, start + CHUNK) });
    return out;
  }).map((piece, index) => ({ ...piece, index, folded: fold(piece.text) }));
  const terms = [...new Set(fold(message).split(/[^\p{L}\p{N}.]+/u).map((word) => word.replace(/^(?:ال|وال|بال|لل)/u, "")).filter((word) => word.length >= 2 && !STOP.has(word)))];
  // A word found in every passage («سعر» in a price list) tells them apart less than a rare one («الكنافة»).
  const weight = new Map(terms.map((term) => [term, (GENERIC.has(term) ? 0.25 : 1) * Math.log(1 + pieces.length / Math.max(1, pieces.filter((piece) => piece.folded.includes(term)).length))]));
  const scored = pieces.map((piece) => ({ piece, score: terms.reduce((sum, term) => sum + (piece.folded.includes(term) ? weight.get(term)! : 0), 0) }));
  const best = Math.max(0, ...scored.map((entry) => entry.score));
  const useOrder = SUMMARY.test(fold(message)) || best === 0;
  const chosen = (useOrder ? scored.slice(0, MAX_CHUNKS) : [...scored].sort((a, b) => b.score - a.score || a.piece.index - b.piece.index).filter((entry) => entry.score >= best * 0.75).slice(0, MAX_CHUNKS))
    .sort((a, b) => a.piece.index - b.piece.index);
  const kept = chosen.filter((entry) => !SUSPICIOUS.test(entry.piece.text));
  return {
    fileName: document.fileName,
    pageCount: document.pageCount,
    truncated: document.truncated,
    chunks: kept.map((entry) => ({ id: `d${entry.piece.index + 1}`, page: entry.piece.page, excerpt: entry.piece.text })),
    quarantined: chosen.length - kept.length,
  };
}

/** For the model turn: the matching passages when this message is about the attached file. */
export async function documentForTurn(conversationId: string, actorId: string, message: string): Promise<DocumentExcerpts | undefined> {
  if (!pdfReadEnabled()) return undefined;
  const focus = await documentInFocus(conversationId, actorId);
  if (!focus || !(focus.immediate || DOC_WORDS.test(fold(message)))) return undefined;
  const excerpts = rankExcerpts(focus.document, message);
  return excerpts.chunks.length ? excerpts : undefined;
}

