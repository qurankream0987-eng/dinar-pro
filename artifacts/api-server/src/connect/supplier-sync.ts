/**
 * A supplier's system keeps the prices and quantities of their products here up to date
 * (DINAR_CONNECT_SUPPLIER_SYNC, off by default).
 *
 * It rides on the existing catalog pull: the same approved integration on the supplier's own verified
 * site, read by hand or by the automatic refresh. The source is either the JSON catalog, whose items may
 * carry `trade` (barcode, code, stock, minimum, tiers), or simply the address of the price file the
 * supplier's program already exports (.xlsx or .csv), which is how most distributors work.
 *
 * A row changes only the supplier's own listing with that barcode or code, never one matched by title, and
 * through the same authority as an edit by hand. A price that moves by more than half, or that cannot be
 * read or has no currency, is left as it was and told to the supplier once. Nothing new is published and no
 * model is called.
 */
import { createHash, randomUUID } from "node:crypto";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { connectAuditEvents, db, messages, offers } from "@workspace/db";
import { minorToDecimal } from "@workspace/global";
import type { ConnectCatalogBatch, ConnectCatalogReceipt } from "@workspace/api-zod/connect-platform";
import { logger } from "../lib/logger";
import type { marketFor } from "../lib/markets";
import { sheetProducts } from "../lib/catalog-import/sheet-products";
import { readSheet, SHEET_LIMITS } from "../lib/catalog-import/sheet-reader";
import { applyListingChange, changeOf, isLarge, knownListing, listingFinder } from "../lib/catalog-import/updates";
import { parseConnectCatalogDocument } from "./catalog-document";
import { ownerConversation } from "./manual-link";
import type { ConnectNetwork } from "./network";
import { connectAudit } from "./partners";
import { connectError } from "./provider-registry";
import { formatMinor } from "../lib/promotions";

export const supplierSyncEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_CONNECT_SUPPLIER_SYNC === "true";

type Row = Parameters<typeof changeOf>[0];
export type SupplierPrices = NonNullable<ConnectCatalogReceipt["prices"]>;
const AUDIT = "SUPPLIER_PRICES_SYNCED";
const MAX_FILE_BYTES = 5 * 1024 * 1024;

const invalid = (message: string) => connectError(502, "PROVIDER_INVALID_CATALOG", message);

/** The source as the supplier serves it: the agreed JSON catalog, or their price file. */
export async function readSupplierSource(network: ConnectNetwork, endpoint: string, hostname: string, authorization?: string): Promise<{ batch: ConnectCatalogBatch } | { rows: Row[]; fileId: string }> {
  const response = await network.request(endpoint, [hostname], {
    headers: { accept: "application/json, text/csv, application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ...(authorization ? { authorization } : {}) },
    binary: true,
    maxBytes: MAX_FILE_BYTES,
  });
  const type = response.contentType.split(";")[0]!.trim().toLowerCase();
  if (/^application\/(?:[a-z0-9.-]+\+)?json$/.test(type)) {
    if (response.bytes.length > 131_072) throw connectError(502, "PROVIDER_RESPONSE_TOO_LARGE", "رد المزوّد تجاوز الحد المسموح");
    return { batch: parseConnectCatalogDocument(response.bytes.toString("utf8")) };
  }
  const path = new URL(endpoint).pathname.toLowerCase();
  const plain = type === "text/plain" || type === "application/octet-stream" || type === "application/vnd.ms-excel";
  const kind = type === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" || (plain && path.endsWith(".xlsx")) ? "XLSX" : type === "text/csv" || type === "application/csv" || (plain && path.endsWith(".csv")) ? "CSV" : undefined;
  if (!kind) throw connectError(502, "PROVIDER_INVALID_CONTENT_TYPE", "يلزم كتالوج JSON أو ملف أسعار Excel أو CSV؛ لم تُفسر صفحة أو تعليمات المزوّد");
  const read = readSheet(response.bytes, kind);
  if (!read.ok) throw invalid("تعذرت قراءة ملف الأسعار من نظامك");
  const found = sheetProducts(read.sheets, { codes: true, max: SHEET_LIMITS.maxRows });
  if (!found.ok) throw invalid("لم أجد في ملف الأسعار أعمدة واضحة للباركود أو الرمز والسعر أو الكمية");
  return { rows: found.items, fileId: createHash("sha256").update(response.bytes).digest("hex").slice(0, 32) };
}

/** The catalog's items that say which product they are, as price rows. «Unavailable» is a stock of 0. */
export function batchRows(batch: ConnectCatalogBatch): Row[] {
  return batch.items.flatMap((item) => {
    if (!item.trade) return [];
    const stock = item.trade.stock ?? (item.availability === "UNAVAILABLE" ? 0 : undefined);
    const amount = item.price ? formatMinor(item.price.amountMinor, item.price.minorUnitScale) : "";
    return [{ ...(item.price ? { price: { raw: amount, amount, currency: item.price.currency as never } } : {}), trade: { ...item.trade, ...(stock !== undefined ? { stock } : {}) } }];
  });
}

/** Applies the rows to the supplier's own listings inside the caller's transaction, which holds the integration. */
export async function applySupplierPrices(tx: any, input: { ownerId: string; partnerId: string; integrationId: string; market: Awaited<ReturnType<typeof marketFor>>; rows: Row[] }): Promise<SupplierPrices> {
  const { ownerId, market } = input;
  const currency = market.currencyCode;
  const own = await tx.select().from(offers).where(and(eq(offers.sellerId, ownerId), eq(offers.marketId, market.id), inArray(offers.status, ["DRAFT", "PUBLISHED", "PAUSED"])));
  const find = listingFinder(own.map(knownListing), (title) => title);
  const done: SupplierPrices = { updated: 0, unchanged: 0, held: 0, unknown: 0 };
  const held: string[] = [];
  const taken = new Set<string>();
  for (const row of input.rows) {
    // By code only: a title is too loose for a change nobody looks at first.
    const known = find({ name: "", barcode: row.trade?.barcode, sku: row.trade?.sku });
    if (!known || taken.has(known.listingId)) {
      done.unknown++;
      continue;
    }
    taken.add(known.listingId);
    const { change, problem } = changeOf(row, known, currency);
    const hold = (why: string) => {
      done.held++;
      held.push(`«${known.title.slice(0, 60)}» ${why}`);
    };
    if (problem) hold(problem === "WHOLESALE_INVALID" ? "أسعار الكميات لا تتوافق مع سعره" : problem === "PRICE_UNREADABLE" ? "سعره غير واضح" : "عملة سعره غير مذكورة أو مختلفة");
    else if (!Object.keys(change).length) done.unchanged++;
    else if (isLarge(known.priceMinor, change.priceMinor)) hold(`من ${minorToDecimal(known.priceMinor!, currency)} إلى ${minorToDecimal(change.priceMinor!, currency)}`);
    else
      try {
        await tx.transaction((one: any) => applyListingChange(one, { listingId: known.listingId, ownerId, market, change }));
        done.updated++;
      } catch (error) {
        const { status, message } = error as { status?: number; message?: string };
        const refusal = status && status < 500 && message ? `: ${message.slice(0, 120).replace(/\.$/, "")}` : "";
        if (!refusal) logger.warn({ err: error, listingId: known.listingId }, "Supplier sync: one listing was not updated");
        hold(`لم يُقبل تعديله${refusal}`);
      }
  }
  const heldDigest = held.length ? createHash("sha256").update([...held].sort().join("\n")).digest("hex") : undefined;
  const [last] = await tx
    .select({ digest: sql<string | null>`${connectAuditEvents.details} ->> 'heldDigest'` })
    .from(connectAuditEvents)
    .where(and(eq(connectAuditEvents.partnerId, input.partnerId), eq(connectAuditEvents.action, AUDIT), sql`${connectAuditEvents.details} ->> 'integrationId' = ${input.integrationId}`))
    .orderBy(desc(connectAuditEvents.createdAt))
    .limit(1);
  await connectAudit(tx, input.partnerId, null, "SYSTEM", AUDIT, { integrationId: input.integrationId, ...done, ...(heldDigest ? { heldDigest } : {}) });
  // Told once: the same products left for the same reason are not repeated every few hours.
  if (heldDigest && last?.digest !== heldDigest) {
    const conversationId = await ownerConversation(tx, { ownerId, marketId: market.id, title: "أسعار نظامك" });
    const more = held.length > 5 ? `، و${held.length - 5} غيرها` : "";
    await tx.insert(messages).values({
      id: randomUUID(),
      conversationId,
      senderId: null,
      actor: "ASSISTANT",
      body: `قرأت الأسعار من نظامك. منتجات عُدّلت: ${done.updated}. منتجات تركتها كما هي لتراجعها: ${held.length}، وهي ${held.slice(0, 5).join("، ")}${more}. إن كان الجديد صحيحًا فعدّل المنتج بنفسك أو أرسل لي ملف الأسعار هنا لتختار ما يُطبّق.`,
      metadata: { kind: "SUPPLIER_PRICES_HELD", integrationId: input.integrationId },
    });
  }
  return done;
}

/** The last price reading of a business, for «حالة ربط متجري». */
export async function lastSupplierPrices(partnerId: string): Promise<{ at: Date; updated: number; held: number } | undefined> {
  const [row] = await db.select({ at: connectAuditEvents.createdAt, details: connectAuditEvents.details }).from(connectAuditEvents).where(and(eq(connectAuditEvents.partnerId, partnerId), eq(connectAuditEvents.action, AUDIT))).orderBy(desc(connectAuditEvents.createdAt)).limit(1);
  return row ? { at: row.at, updated: Number(row.details.updated ?? 0), held: Number(row.details.held ?? 0) } : undefined;
}
