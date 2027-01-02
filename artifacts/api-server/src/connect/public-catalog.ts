/**
 * Connect public preview (owner decision 2026-12-23, «الأول الآن"), behind DINAR_CONNECT_PUBLIC_PREVIEW.
 *
 * «اربط متجري <رابط>» reads the store's public product page once (the existing guarded website reader:
 * public addresses only, no scripts, bounded) and keeps a small snapshot. The owner sees it in the chat
 * at once. Buyers see it only after an independent admin took a quick look at the site and listed it,
 * and only as cards marked unverified whose purchase button opens the product page on the store's own
 * domain. A changed snapshot goes back to review, so what buyers see is what was reviewed.
 *
 * This level never creates orders inside Jassim, never calls a store API and never carries a payment
 * link, CliQ or cash on delivery: those stay behind site verification and partner approval.
 */
import { autoReviewOn } from "../lib/auto-review";
import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { connectPublicCatalogs, db, users, type PublicCatalogItem } from "@workspace/db";
import type { UniversalCard } from "@workspace/api-zod/connect";
import { consumeRateLimit } from "../lib/auth-rate-limiter";
import { ConnectNetwork } from "./network";
import { isStorePhoto, storePhotoPath } from "./store-photo";
import { connectError } from "./provider-registry";
import { connectWooCartEnabled, readWebsiteCatalog, shopifyCartRefs, wooCartRefs } from "./website-catalog";
import { detectStoreFromUrlAndSignals } from "./url-auto-connect";
import { PAGE_MAX_BYTES, connectCatalogReadersEnabled, drawnByScript, readFailureReason, readScriptDrawnStore, readShopifyProductsJson, readSitemapProducts, shopifyCurrency } from "./public-readers";
import { connectUcpEnabled, createUcpCart, discoverUcp, readUcpCatalog, ucpPermalink, type UcpProfile } from "./ucp";
import { assertConnectAdmin, foldSearchText, matchesTokenForms, searchTokenForms, type ConnectActor, type ConnectMarket } from "./partners";

/** One tap to pay on the store's own site, and «أكملت الشراء؟» on return (DINAR_CONNECT_BUY_WINDOW). */
export function connectBuyWindowEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_BUY_WINDOW?.trim().toLowerCase() === "true";
}

export function connectPublicPreviewEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_PUBLIC_PREVIEW?.trim().toLowerCase() === "true";
}

/**
 * DINAR_CONNECT_EASY_LINK (owner decision 2026-12-28): a pasted store link shows its public products to buyers
 * at once, marked unverified, and the admin's look comes after instead of before. The row keeps its true
 * status (PENDING_REVIEW, never LISTED without an independent reviewer); the admin may still reject or hide it.
 * A snapshot held back carries a reason: a store rejected before, or one of too many from the same account.
 */
export function connectEasyLinkEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_EASY_LINK?.trim().toLowerCase() === "true";
}
const UNREVIEWED_STORES_PER_OWNER = 5;
const isLive = (row: { status: string; reviewReason: string | null }) =>
  row.status === "LISTED" || (connectEasyLinkEnabled() && row.status === "PENDING_REVIEW" && row.reviewReason === null);
const liveRows = () =>
  connectEasyLinkEnabled()
    ? or(eq(connectPublicCatalogs.status, "LISTED"), and(eq(connectPublicCatalogs.status, "PENDING_REVIEW"), isNull(connectPublicCatalogs.reviewReason)))!
    : eq(connectPublicCatalogs.status, "LISTED");

const PREVIEW_ITEMS = 6;
export const UNVERIFIED_NOTICE =
  "متجر غير موثّق في جاسم: البيانات من صفحة الموقع العامة كما هي. الشراء والدفع على موقع المتجر نفسه، وجاسم لا يستلم المال ولا يضمن الطلب.";

const digestOf = (items: PublicCatalogItem[]) => createHash("sha256").update(JSON.stringify(items)).digest("hex");

/** Only a same-host https path: anything else is never a destination. */
export function publicItemUrl(hostname: string, targetPath: string) {
  if (!targetPath.startsWith("/") || targetPath.startsWith("//") || /[\s\\]/.test(targetPath)) return null;
  try {
    const url = new URL(targetPath, `https://${hostname}`);
    return url.protocol === "https:" && url.hostname === hostname && !url.username && !url.password ? url.toString() : null;
  } catch {
    return null;
  }
}

export type PublicPreview =
  | {
      status: "PENDING_REVIEW" | "LISTED" | "REJECTED" | "HIDDEN"; live: boolean; catalogId: string; itemCount: number; items: { title: string; price: PublicCatalogItem["price"]; availability?: PublicCatalogItem["availability"] }[]; observedAt: string;
      /** What this read itself found (the link-flow scan card): counts over the kept items and the page's own platform signals. */
      scan?: { priced: number; available: number; availabilityKnown: number; services: number; platform?: string; platformLabel?: string; mcpAdvertised: boolean; ucp?: UcpProfile };
    }
  | { status: "UNREADABLE"; reason: string };

type PublicSignals = { platform?: string; platformLabel?: string; mcpAdvertised: boolean };
type PublicStoreRead = { items: PublicCatalogItem[]; signals: PublicSignals; ucp?: UcpProfile; ucpRead: boolean; reason?: string };

/** One bounded read of the store's public pages (guarded network, no scripts, nothing sent to the store). */
async function readPublicStore(input: { hostname: string; pageUrl: string; network?: ConnectNetwork }): Promise<PublicStoreRead> {
  let observation: Awaited<ReturnType<typeof readWebsiteCatalog>> | undefined;
  let readError: unknown;
  let pageHtml = "";
  const readers = connectCatalogReadersEnabled();
  let cartRefs: Record<string, string> = {};
  let wooRefs: Record<string, string> = {};
  let signals: PublicSignals = { mcpAdvertised: false };
  try {
    observation = await readWebsiteCatalog(input.network ?? new ConnectNetwork(), input.pageUrl, { hostname: input.hostname, allowedPathPrefixes: ["/"], categoryId: "other" }, (html) => {
      if (readers) pageHtml = html.slice(0, 400_000);
      if (connectBuyWindowEnabled()) cartRefs = shopifyCartRefs(html, input.hostname);
      if (connectBuyWindowEnabled() && connectWooCartEnabled() && !Object.keys(cartRefs).length) wooRefs = wooCartRefs(html, input.hostname);
      const detected = detectStoreFromUrlAndSignals({ rawUrl: input.pageUrl, partnerSeed: "", htmlSnippet: html });
      signals = {
        ...(detected.ok && detected.discovery.platform !== "GENERIC_STORE" ? { platform: detected.discovery.platform, platformLabel: detected.discovery.platformLabelAr } : {}),
        mcpAdvertised: /\.well-known\/mcp/i.test(html.slice(0, 32_000)),
      };
    }, readers ? PAGE_MAX_BYTES : undefined);
  } catch (error) {
    const status = (error as { status?: number }).status;
    // DINAR_CONNECT_CATALOG_READERS: a failed page is not the end; other public readers are tried and the reason is kept.
    if (!readers) {
      if (status && status < 500 && status !== 429) throw error;
      return { items: [], signals, ucpRead: false, reason: "تعذرت قراءة صفحة المتجر العامة الآن؛ تأكد أن الرابط يفتح صفحة منتجات عامة." };
    }
    readError = error;
  }
  let pageItems: PublicCatalogItem[] = (observation?.items ?? [])
    .map((item) => ({ title: item.title, description: item.description.slice(0, 300), kind: item.kind, targetPath: item.targetPath, price: item.price ? { amountMinor: item.price.amountMinor, currency: item.price.currency, minorUnitScale: item.price.minorUnitScale } : null, availability: item.availability, ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}), ...(cartRefs[item.targetPath] ? { cartRef: cartRefs[item.targetPath] } : wooRefs[item.targetPath] ? { cartRef: wooRefs[item.targetPath], cartKind: "WOO" as const } : {}) }))
    .filter((item) => publicItemUrl(input.hostname, item.targetPath) !== null)
    .slice(0, 100);
  const tried: string[] = [];
  let scriptDrawn = false;
  if (readers && !pageItems.length) {
    const network = input.network ?? new ConnectNetwork();
    const shopify = await readShopifyProductsJson(network, input.hostname, shopifyCurrency(pageHtml));
    tried.push("products.json");
    pageItems = shopify.filter((item) => publicItemUrl(input.hostname, item.targetPath) !== null).map((item) => (connectBuyWindowEnabled() ? item : { ...item, cartRef: undefined }));
    if (shopify.length && !signals.platform) signals = { ...signals, platform: "SHOPIFY", platformLabel: "شوبيفاي (Shopify)" };
    if (!pageItems.length) {
      tried.push("sitemap.xml");
      pageItems = (await readSitemapProducts(network, input.hostname)).filter((item) => publicItemUrl(input.hostname, item.targetPath) !== null).slice(0, 100);
    }
    scriptDrawn = pageHtml !== "" && drawnByScript(pageHtml);
    if (!pageItems.length && pageHtml)
      pageItems = (await readScriptDrawnStore(network, input.hostname, pageHtml)).filter((item) => publicItemUrl(input.hostname, item.targetPath) !== null);
  }
  const ucp = connectUcpEnabled() ? await discoverUcp(input.network ?? new ConnectNetwork(), input.hostname) : undefined;
  // DINAR_CONNECT_UCP_AGENT: the store's own UCP catalog (exact variant ids and prices) replaces what the page showed.
  const ucpItems = ucp ? (await readUcpCatalog(input.network ?? new ConnectNetwork(), input.hostname, ucp)).filter((item) => publicItemUrl(input.hostname, item.targetPath) !== null) : [];
  const items = ucpItems.length ? ucpItems : pageItems;
  if (!items.length)
    return {
      items, signals, ucpRead: false,
      reason: scriptDrawn
        ? "متجرك يعرض منتجاته بالجافاسكربت، ولم أجد فيه قائمة منتجات عامة أقرؤها. اطلب من مطوّرك إضافة بيانات schema.org Product إلى صفحات المنتجات، أو اكتب «اربط متجري بمفتاح»."
        : readers
        ? `${readError ? readFailureReason(readError) : "لم أجد في الصفحة منتجات بصيغة قابلة للقراءة (schema.org Product)."}${tried.length ? ` وجرّبت أيضًا ${tried.join(" و")} دون منتجات.` : ""} جرّب رابط صفحة منتج أو تصنيف.`
        : "لم أجد في الصفحة منتجات بصيغة قابلة للقراءة (schema.org Product). جرّب رابط صفحة المنتجات أو التصنيف.",
    };
  return { items, signals, ...(ucp ? { ucp } : {}), ucpRead: ucpItems.length > 0 };
}

/** Buyers never see a price older than this from an unverified store without a new read (one read a day per store). */
export const PUBLIC_REFRESH_MS = 24 * 3_600_000;
const publicAttempts = new Map<string, number>();

/**
 * Keeps LISTED stores current (DINAR_CONNECT_AUTO_REFRESH): before this, a listed price stayed as it was
 * on the day of the review. Only the products the admin reviewed are updated, matched by page and title;
 * a new or renamed product waits for the owner's next read and its review. A product the page no longer
 * shows keeps its place (open cards point to it by position) with no price and unknown stock.
 */
export async function refreshListedPublicCatalogs(input: { now?: Date; network?: ConnectNetwork; limit?: number } = {}): Promise<{ due: number; updated: number; failed: number }> {
  const run = { due: 0, updated: 0, failed: 0 };
  if (!connectPublicPreviewEnabled()) return run;
  const now = input.now ?? new Date();
  const rows = (
    await db
      .select()
      .from(connectPublicCatalogs)
      .where(and(liveRows(), lt(connectPublicCatalogs.observedAt, new Date(now.getTime() - PUBLIC_REFRESH_MS))))
      .orderBy(asc(connectPublicCatalogs.observedAt))
      .limit(100)
  ).filter((row) => now.getTime() - (publicAttempts.get(row.id) ?? 0) >= PUBLIC_REFRESH_MS / 4);
  run.due = rows.length;
  for (const row of rows.slice(0, input.limit ?? 3)) {
    publicAttempts.set(row.id, now.getTime());
    try {
      const read = await readPublicStore({ hostname: row.hostname, pageUrl: row.pageUrl, ...(input.network ? { network: input.network } : {}) });
      const fresh = new Map(read.items.map((item) => [`${item.targetPath}\n${item.title}`, item]));
      const seen = row.items.filter((item) => fresh.has(`${item.targetPath}\n${item.title}`)).length;
      if (!seen) {
        run.failed += 1;
        continue;
      }
      const items = row.items.map((item) => {
        const current = fresh.get(`${item.targetPath}\n${item.title}`);
        return current ? { ...current, description: item.description } : { ...item, price: null, availability: "UNKNOWN" as const };
      });
      const [updated] = await db
        .update(connectPublicCatalogs)
        .set({ items, snapshotDigest: digestOf(items), observedAt: now, updatedAt: now })
        // The admin may hide the store, or its owner re-read it, while the page was loading: that wins.
        .where(and(eq(connectPublicCatalogs.id, row.id), eq(connectPublicCatalogs.status, row.status), eq(connectPublicCatalogs.snapshotDigest, row.snapshotDigest)))
        .returning({ id: connectPublicCatalogs.id });
      if (updated) {
        run.updated += 1;
        publicAttempts.delete(row.id);
      }
    } catch {
      run.failed += 1;
    }
  }
  return run;
}

/**
 * The one tap: read the public page, keep the snapshot, and say what the owner and buyers see.
 * A LISTED or REJECTED snapshot that did not change keeps its decision; a HIDDEN one stays hidden.
 */
export async function previewPublicCatalog(input: { actorId: string; market: ConnectMarket; hostname: string; pageUrl: string; network?: ConnectNetwork }): Promise<PublicPreview> {
  const limited = await consumeRateLimit(
    [
      { scope: "connect-public-preview-owner", value: input.actorId },
      { scope: "connect-public-preview-host", value: input.hostname },
    ],
    3600,
    10,
  );
  if (limited) return { status: "UNREADABLE", reason: "قرأت هذا المتجر مرات كثيرة خلال ساعة؛ حاول لاحقًا." };
  const { items, signals, ucp, ucpRead, reason } = await readPublicStore(input);
  if (reason) return { status: "UNREADABLE", reason };
  const digest = digestOf(items);
  const now = new Date();
  const row = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(connectPublicCatalogs)
      .where(and(eq(connectPublicCatalogs.ownerUserId, input.actorId), eq(connectPublicCatalogs.marketId, input.market.id), eq(connectPublicCatalogs.hostname, input.hostname)))
      .for("update");
    if (!existing) {
      const waiting = connectEasyLinkEnabled()
        ? await tx.select({ id: connectPublicCatalogs.id }).from(connectPublicCatalogs)
          .where(and(eq(connectPublicCatalogs.ownerUserId, input.actorId), eq(connectPublicCatalogs.status, "PENDING_REVIEW"), ne(connectPublicCatalogs.hostname, input.hostname))).limit(UNREVIEWED_STORES_PER_OWNER)
        : [];
      // Rejected or hidden once, by whichever account linked it: another account cannot bring it back before a review.
      const [refused] = connectEasyLinkEnabled()
        ? await tx.select({ id: connectPublicCatalogs.id }).from(connectPublicCatalogs)
          .where(and(eq(connectPublicCatalogs.marketId, input.market.id), eq(connectPublicCatalogs.hostname, input.hostname), or(inArray(connectPublicCatalogs.status, ["REJECTED", "HIDDEN"]), eq(connectPublicCatalogs.reviewReason, "WAS_REJECTED")))).limit(1)
        : [];
      const reviewReason = refused ? "WAS_REJECTED" : !autoReviewOn() && waiting.length >= UNREVIEWED_STORES_PER_OWNER ? "MANY_UNREVIEWED" : null;
      const [created] = await tx
        .insert(connectPublicCatalogs)
        .values({ id: randomUUID(), ownerUserId: input.actorId, marketId: input.market.id, hostname: input.hostname, pageUrl: input.pageUrl, status: "PENDING_REVIEW", items, itemCount: items.length, snapshotDigest: digest, observedAt: now, reviewReason })
        .returning();
      return created!;
    }
    const unchanged = existing.snapshotDigest === digest;
    const status = existing.status === "HIDDEN" ? "HIDDEN" : unchanged ? existing.status : "PENDING_REVIEW";
    // A store the admin rejected stays out of the search until the admin lists it.
    const heldBack = existing.status === "REJECTED" ? "WAS_REJECTED" : existing.status === "PENDING_REVIEW" ? existing.reviewReason : null;
    const [updated] = await tx
      .update(connectPublicCatalogs)
      .set({
        pageUrl: input.pageUrl,
        items,
        itemCount: items.length,
        snapshotDigest: digest,
        observedAt: now,
        status,
        updatedAt: now,
        ...(status === "PENDING_REVIEW" ? { reviewedBy: null, reviewedAt: null, reviewReason: heldBack } : {}),
      })
      .where(eq(connectPublicCatalogs.id, existing.id))
      .returning();
    return updated!;
  });
  return {
    status: row.status as "PENDING_REVIEW" | "LISTED" | "REJECTED" | "HIDDEN",
    live: isLive(row),
    catalogId: row.id,
    itemCount: row.itemCount,
    items: row.items.slice(0, PREVIEW_ITEMS).map((item) => ({ title: item.title, price: item.price, availability: item.availability })),
    observedAt: row.observedAt.toISOString(),
    scan: {
      priced: row.items.filter((item) => item.price).length,
      available: row.items.filter((item) => item.availability === "AVAILABLE").length,
      availabilityKnown: row.items.filter((item) => item.availability !== "UNKNOWN").length,
      services: row.items.filter((item) => item.kind === "SERVICE").length,
      ...signals,
      ...(ucp ? { ucp: { ...ucp, ...(ucpRead ? { catalogRead: true } : {}) } } : {}),
    },
  };
}

export type PublicCatalogReview = {
  catalogId: string;
  hostname: string;
  pageUrl: string;
  ownerName: string;
  itemCount: number;
  snapshotDigest: string;
  observedAt: string;
  items: { title: string; price: PublicCatalogItem["price"]; url: string }[];
};

/** The admin's queue: sites waiting for a quick look, oldest first, never the admin's own. */
export async function publicCatalogQueue(actor: ConnectActor, market: ConnectMarket, limit = 5): Promise<PublicCatalogReview[]> {
  await assertConnectAdmin(actor);
  const rows = await db
    .select({ catalog: connectPublicCatalogs, ownerName: users.displayName })
    .from(connectPublicCatalogs)
    .innerJoin(users, eq(users.id, connectPublicCatalogs.ownerUserId))
    .where(and(eq(connectPublicCatalogs.marketId, market.id), eq(connectPublicCatalogs.status, "PENDING_REVIEW")))
    .orderBy(connectPublicCatalogs.updatedAt)
    .limit(Math.min(Math.max(limit, 1), 10) + 1);
  return rows
    .filter((row) => row.catalog.ownerUserId !== actor.id)
    .slice(0, limit)
    .map(({ catalog, ownerName }) => ({
      catalogId: catalog.id,
      hostname: catalog.hostname,
      pageUrl: catalog.pageUrl,
      ownerName,
      itemCount: catalog.itemCount,
      snapshotDigest: catalog.snapshotDigest,
      observedAt: catalog.observedAt.toISOString(),
      items: catalog.items.slice(0, 8).map((item) => ({ title: item.title, price: item.price, url: publicItemUrl(catalog.hostname, item.targetPath)! })),
    }));
}

/**
 * LIST shows the reviewed snapshot to buyers; REJECT and HIDE keep it from them. The decision is on
 * the snapshot the admin saw (expectedDigest): a newer read must be looked at again.
 */
export async function reviewPublicCatalog(actor: ConnectActor, market: ConnectMarket, catalogId: string, input: { decision: "LIST" | "REJECT" | "HIDE"; expectedDigest: string; reason?: string }) {
  return db.transaction(async (tx) => {
    await assertConnectAdmin(actor, tx);
    const [row] = await tx.select().from(connectPublicCatalogs).where(eq(connectPublicCatalogs.id, catalogId)).for("update");
    if (!row || row.marketId !== market.id || row.ownerUserId === actor.id) throw connectError(404, "NOT_FOUND", "المتجر غير موجود للمراجعة المستقلة");
    if (row.snapshotDigest !== input.expectedDigest) throw connectError(409, "STALE_REVIEW", "تغيّرت منتجات المتجر منذ عرضها؛ راجع النسخة الجديدة");
    if (input.decision === "LIST" && row.status === "HIDDEN") throw connectError(409, "HIDDEN", "أخفيت هذا المتجر سابقًا؛ لا يُعرض إلا بقرار جديد بعد مراجعة");
    const status = input.decision === "LIST" ? "LISTED" : input.decision === "REJECT" ? "REJECTED" : "HIDDEN";
    const now = new Date();
    const [updated] = await tx
      .update(connectPublicCatalogs)
      .set({ status, reviewedBy: actor.id, reviewedAt: now, reviewReason: input.reason?.trim().slice(0, 300) || null, updatedAt: now })
      .where(eq(connectPublicCatalogs.id, catalogId))
      .returning();
    // The same store waiting under another account goes out too, and stays in the queue.
    if (connectEasyLinkEnabled() && status !== "LISTED")
      await tx.update(connectPublicCatalogs).set({ reviewReason: "WAS_REJECTED", updatedAt: now })
        .where(and(eq(connectPublicCatalogs.marketId, market.id), eq(connectPublicCatalogs.hostname, updated!.hostname), eq(connectPublicCatalogs.status, "PENDING_REVIEW")));
    return { catalogId, hostname: updated!.hostname, status };
  });
}

/** The owner takes their own store out of the search. A rejected or hidden one keeps the admin's decision. */
export async function withdrawPublicCatalog(actorId: string, market: ConnectMarket, hostname: string) {
  const rows = await db.delete(connectPublicCatalogs)
    .where(and(eq(connectPublicCatalogs.ownerUserId, actorId), eq(connectPublicCatalogs.marketId, market.id), eq(connectPublicCatalogs.hostname, hostname), liveRows()))
    .returning({ id: connectPublicCatalogs.id });
  // Another account may have linked the same public page; that one is not this account's to take out.
  const [other] = await db.select({ id: connectPublicCatalogs.id }).from(connectPublicCatalogs)
    .where(and(eq(connectPublicCatalogs.marketId, market.id), eq(connectPublicCatalogs.hostname, hostname), liveRows())).limit(1);
  return { removed: rows.length > 0, stillShown: Boolean(other) };
}

const PUBLIC_PREFIX = "public:";

/** Listed unverified items matching every query word, as unverified external cards (never internal). */
export async function publicCatalogCards(market: ConnectMarket, query: string, options: { excludeHosts?: Set<string>; limit: number }): Promise<UniversalCard[]> {
  if (!connectPublicPreviewEnabled() || options.limit <= 0) return [];
  const tokens = searchTokenForms(query);
  if (!tokens.length) return [];
  const rows = await db
    .select()
    .from(connectPublicCatalogs)
    .where(and(eq(connectPublicCatalogs.marketId, market.id), liveRows()))
    .orderBy(sql`${connectPublicCatalogs.reviewedAt} desc nulls last`, desc(connectPublicCatalogs.updatedAt))
    .limit(50);
  const cards: UniversalCard[] = [];
  const hosts = new Set<string>();
  for (const row of rows) {
    if (options.excludeHosts?.has(row.hostname) || hosts.has(row.hostname)) continue;
    row.items.forEach((item, index) => {
      if (cards.length >= options.limit) return;
      const text = foldSearchText(`${item.title} ${item.description}`);
      if (!matchesTokenForms(text, tokens)) return;
      const card = publicItemCard(row, index, market);
      if (!card) return;
      cards.push(card);
      hosts.add(row.hostname);
    });
    if (cards.length >= options.limit) break;
  }
  return cards;
}

type PublicCatalogRow = typeof connectPublicCatalogs.$inferSelect;

/** One item of a shown store as an unverified external card (never internal); null when it has no same-host page. */
function publicItemCard(row: PublicCatalogRow, index: number, market: ConnectMarket): UniversalCard | null {
  const item = row.items[index];
  if (!item || !publicItemUrl(row.hostname, item.targetPath)) return null;
  const id = `${PUBLIC_PREFIX}${row.id}:${index}`;
  const price = item.price && item.price.currency === market.currencyCode ? item.price : null;
  return {
    version: 1,
    id,
    kind: item.kind === "SERVICE" ? "EXTERNAL_SERVICE" : "EXTERNAL_PRODUCT",
    commerceMode: "EXTERNAL_REFERRAL",
    title: item.title.slice(0, 180),
    ...(item.description ? { description: item.description.slice(0, 700) } : {}),
    ...(item.imageUrl ? { photo: storePhotoPath("public", row.id, item.imageUrl) } : {}),
    providerId: `${PUBLIC_PREFIX}${row.id}`,
    facts: [{ label: "التوثيق", value: "متجر غير موثّق", source: "PROVIDER_RECORD" }],
    price: price ? { amountMinor: price.amountMinor, currency: price.currency, minorUnitScale: price.minorUnitScale } : null,
    availability: item.availability,
    checkedAt: row.observedAt.toISOString(),
    sourceLabel: `${row.hostname} — غير موثّق، من صفحة الموقع العامة`,
    externalActions: [{ kind: "EXTERNAL_LINK", providerId: `${PUBLIC_PREFIX}${row.id}`, targetId: id, intent: "VIEW_ON_PROVIDER", label: "اشترِ من موقع المتجر" }],
    disclosure: UNVERIFIED_NOTICE,
  };
}

/**
 * Store card (DINAR_CONNECT_STORE_CARD): the shown items of one store that is still live in this market,
 * as the same unverified cards the search gives. Null when the store is no longer shown.
 */
export async function publicStoreCards(market: ConnectMarket, catalogId: string) {
  if (!connectPublicPreviewEnabled()) return null;
  const [row] = await db.select().from(connectPublicCatalogs).where(and(eq(connectPublicCatalogs.id, catalogId), liveRows()));
  if (!row || row.marketId !== market.id) return null;
  const cards = row.items.map((_, index) => publicItemCard(row, index, market)).filter((card): card is UniversalCard => card !== null);
  return { catalogId: row.id, hostname: row.hostname, cards };
}

/** The live store a card id or provider id names (public:<catalog>[:<index>]). */
export const publicCatalogIdOf = (providerId: string | undefined) => /^public:([0-9a-f-]{36})(?::\d{1,3})?$/.exec(providerId ?? "")?.[1];

export const isPublicCatalogCard = (providerId: string | undefined) => typeof providerId === "string" && providerId.startsWith(PUBLIC_PREFIX);

/** Re-checked at click time: still LISTED in this market, same item, same-host https path. */
export async function publicCatalogDestination(market: ConnectMarket, cardId: string) {
  const match = /^public:([0-9a-f-]{36}):(\d{1,3})$/.exec(cardId);
  if (!match) throw connectError(404, "CARD_UNAVAILABLE", "البطاقة غير متاحة");
  const [row] = await db
    .select()
    .from(connectPublicCatalogs)
    .where(and(eq(connectPublicCatalogs.id, match[1]!), liveRows()));
  const item = row?.items[Number(match[2])];
  const url = row && item && row.marketId === market.id ? publicItemUrl(row.hostname, item.targetPath) : null;
  if (!row || !url) throw connectError(404, "CARD_UNAVAILABLE", "المتجر غير متاح حاليًا");
  return { url, host: row.hostname, providerId: `${PUBLIC_PREFIX}${row.id}` };
}

/** The host of a store that is still shown (store card logo), or undefined. */
export async function publicCatalogHost(catalogId: string): Promise<string | undefined> {
  if (!connectPublicPreviewEnabled()) return undefined;
  const [row] = await db.select({ hostname: connectPublicCatalogs.hostname }).from(connectPublicCatalogs).where(and(eq(connectPublicCatalogs.id, catalogId), liveRows()));
  return row?.hostname;
}

/** The photo's address for a card of a store that is still shown. */
export async function publicCatalogPhoto(catalogId: string, key: string): Promise<string | undefined> {
  if (!connectPublicPreviewEnabled()) return undefined;
  const [row] = await db.select().from(connectPublicCatalogs).where(and(eq(connectPublicCatalogs.id, catalogId), liveRows()));
  return row?.items.find((item) => isStorePhoto(item.imageUrl, key))?.imageUrl;
}

export type PublicCartLine = { cardId: string; quantity: number };
/**
 * The buyer's basket for one unverified store, re-checked now: every item still LISTED, same store,
 * same market. All items with a Shopify variant → one cart permalink on the store's own domain
 * (https://<host>/cart/<variant>:<qty>,…); otherwise each product page, to open one by one.
 */
export async function publicCartPlan(market: ConnectMarket, lines: PublicCartLine[], network?: ConnectNetwork, options: { createCart?: boolean } = {}) {
  if (!lines.length || lines.length > 20) throw connectError(400, "CART_INVALID", "السلة فارغة أو أكبر من الحد");
  const parsed = lines.map((line) => {
    const match = /^public:([0-9a-f-]{36}):(\d{1,3})$/.exec(line.cardId);
    if (!match || !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 20) throw connectError(400, "CART_INVALID", "عنصر سلة غير صالح");
    return { catalogId: match[1]!, index: Number(match[2]), quantity: line.quantity, cardId: line.cardId };
  });
  const catalogId = parsed[0]!.catalogId;
  if (parsed.some((line) => line.catalogId !== catalogId)) throw connectError(400, "CART_MIXED_STORES", "السلة الواحدة لمتجر واحد");
  if (new Set(parsed.map((line) => line.index)).size !== parsed.length) throw connectError(400, "CART_INVALID", "عنصر مكرر في السلة");
  const [row] = await db.select().from(connectPublicCatalogs).where(and(eq(connectPublicCatalogs.id, catalogId), liveRows()));
  if (!row || row.marketId !== market.id) throw connectError(404, "CARD_UNAVAILABLE", "المتجر غير متاح حاليًا");
  const items = parsed.map((line) => {
    const item = row.items[line.index];
    const url = item ? publicItemUrl(row.hostname, item.targetPath) : null;
    if (!item || !url) throw connectError(404, "CARD_UNAVAILABLE", "أحد المنتجات لم يعد متاحًا");
    const cartKind = item.cartKind === "WOO" ? "WOO" as const : item.cartKind === "UCP" ? "UCP" as const : "SHOPIFY" as const;
    const cartRef = item.cartRef && (cartKind === "UCP" ? /^[\x21-\x7e]{1,200}$/ : /^\d{1,20}$/).test(item.cartRef) ? item.cartRef : null;
    return { ...line, title: item.title, url, cartRef, cartKind };
  });
  const allRefs = items.every((item) => item.cartRef);
  const kinds = new Set(items.map((item) => item.cartKind));
  // WooCommerce core adds one product per link; a basket of several opens product by product.
  const cartUrl = !allRefs || kinds.size !== 1
    ? null
    : kinds.has("UCP")
      ? null
      : kinds.has("WOO")
      ? (connectWooCartEnabled() && items.length === 1 ? `https://${row.hostname}/?add-to-cart=${items[0]!.cartRef}&quantity=${items[0]!.quantity}` : null)
      : `https://${row.hostname}/cart/${items.map((item) => `${item.cartRef}:${item.quantity}`).join(",")}`;
  // UCP (DINAR_CONNECT_UCP): a store that declares dev.ucp.shopping.permalink gets its own permalink,
  // re-discovered now; it is a browser navigation the store resolves, never an order.
  const ucp = allRefs && kinds.size === 1 && connectUcpEnabled() && network ? await discoverUcp(network, row.hostname) : undefined;
  const ucpLines = items.map((item) => ({ id: item.cartKind === "SHOPIFY" ? `gid://shopify/ProductVariant/${item.cartRef}` : item.cartRef!, quantity: item.quantity }));
  // DINAR_CONNECT_UCP_AGENT: on the buyer's tap only (createCart), a cart session at the store over UCP MCP.
  const ucpCart = ucp && options.createCart ? await createUcpCart(network!, row.hostname, ucp, ucpLines) : undefined;
  if (ucpCart) return { catalogId, hostname: row.hostname, providerId: `${PUBLIC_PREFIX}${row.id}`, items, via: "UCP" as const, cartUrl: ucpCart, ucpCart: true };
  if (ucp?.permalink)
    return { catalogId, hostname: row.hostname, providerId: `${PUBLIC_PREFIX}${row.id}`, items, via: "UCP" as const, cartUrl: ucpPermalink(ucp.permalink, ucpLines) };
  return { catalogId, hostname: row.hostname, providerId: `${PUBLIC_PREFIX}${row.id}`, cartUrl, items };
}
