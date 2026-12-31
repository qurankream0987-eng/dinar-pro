/**
 * Store card (DINAR_CONNECT_STORE_CARD, off by default): «اشترِ من الموقع» on a Connect result opens the
 * store itself in the chat — its name, its logo, its products — and each product's button opens that
 * product's page on the store's own site (the official purchase page) through the existing outbound
 * capability. Jassim never claims a purchase: the order and the payment happen on the store's site.
 *
 *   - The store is the one behind the card the person was shown (the conversation's own Connect result
 *     set); its products are read again now (a verified partner's published offers, or a listed public
 *     store's items). Nothing comes from model text, and no model is called.
 *   - Name and logo come from the store's own home page (og:site_name / title; the site's touch icon or
 *     Organization logo), read through the guarded Connect network and kept for a day. The logo is
 *     served by Jassim's server like product photos, only while the store is still shown.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { aiResultSets, businessProfiles, connectPartners, connectSites, db } from "@workspace/db";
import { UniversalCardsPayloadSchema, type UniversalCard } from "@workspace/api-zod/connect";
import { ComposedSurfaceSchema, type ComposedSurface } from "@workspace/api-zod/surface-composition";
import { foldArabicLetters, normalizeDigits } from "../ai/arabic-normalization";
import { parseCommandNumbers } from "../ai/action-foundation";
import { ConnectNetwork } from "./network";
import { storePhotoUrl } from "./store-photo";
import type { ConnectMarket } from "./partners";

export function connectStoreCardEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_STORE_CARD?.trim().toLowerCase() === "true";
}

/** The words a result card's «اشترِ من الموقع» button sends for the card at this position. */
export const storeCardMessage = (position: number) => `اشترِ من الموقع رقم ${position}`;

const STORE_REQUEST = /^(?:جاسم\s+)?(?:(?:اشتر|اشتري|اشتريه|ابي اشتري|بدي اشتري|شراء)\s+من\s+(?:ال)?موقع(?:\s+(?:ال)?متجر)?|(?:اعرض|افتح|ورني|وريني|فرجيني)\s+(?:لي\s+)?(?:ال)?متجر)(?:\s|$)/u;

/** «اشترِ من الموقع رقم 2»، «اعرض متجر الأول»، «افتح المتجر الثاني»: the result's position, or undefined. */
export function parseStoreRequest(message: string): number | undefined {
  const text = foldArabicLetters(normalizeDigits(message)).replace(/[؟?!.،,؛;:()«»"']+/g, " ").replace(/\s+/g, " ").trim();
  if (text.length > 80 || !STORE_REQUEST.test(text)) return undefined;
  const ordinal = parseCommandNumbers(text).ordinal;
  return ordinal && Number.isInteger(ordinal) && ordinal >= 1 && ordinal <= 12 ? ordinal : undefined;
}

export type StoreIdentity = { name?: string; logoUrl?: string };

const decode = (text: string) =>
  text.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();

function attributes(tag: string) {
  const found: Record<string, string> = {};
  for (const match of tag.matchAll(/([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) found[match[1]!.toLowerCase()] = match[2] ?? match[3] ?? "";
  return found;
}

/** Pure: the store's own name and logo address from its home page head. Never another site's words. */
export function identityFromHtml(html: string, hostname: string): StoreIdentity {
  const head = html.slice(0, 65_536);
  const metas = [...head.matchAll(/<meta\b[^>]*>/gi)].map((match) => attributes(match[0]));
  const meta = (key: string) => metas.find((entry) => (entry.property ?? entry.name ?? "").toLowerCase() === key)?.content;
  const title = head.match(/<title[^>]*>([^<]{2,160})<\/title>/i)?.[1];
  const rawName = meta("og:site_name") ?? meta("application-name") ?? (title ? title.split(/\s[|–—-]\s/u)[0] : undefined);
  const name = rawName ? decode(rawName).slice(0, 80) : undefined;
  const links = [...head.matchAll(/<link\b[^>]*>/gi)].map((match) => attributes(match[0]));
  const rel = (entry: Record<string, string>) => (entry.rel ?? "").toLowerCase().split(/\s+/);
  const ldLogo = head.match(/"logo"\s*:\s*(?:"([^"]{1,900})"|\{[^}]*?"url"\s*:\s*"([^"]{1,900})")/i);
  const candidates = [
    ldLogo?.[1] ?? ldLogo?.[2],
    ...links.filter((entry) => rel(entry).some((value) => value.startsWith("apple-touch-icon"))).map((entry) => entry.href),
    ...links.filter((entry) => rel(entry).includes("icon") && /\.(?:png|webp|jpe?g)(?:[?#]|$)|image\/(?:png|webp|jpeg)/i.test(`${entry.href ?? ""} ${entry.type ?? ""}`)).map((entry) => entry.href),
  ];
  const logoUrl = candidates.map((candidate) => (candidate ? storePhotoUrl(decode(candidate), hostname) : undefined)).find(Boolean);
  return { ...(name && name.length >= 2 ? { name } : {}), ...(logoUrl ? { logoUrl } : {}) };
}

const DAY_MS = 86_400_000;
const identities = new Map<string, StoreIdentity & { at: number }>();
let identityNetwork: ConnectNetwork | undefined;
/** Tests only: the in-process network that reads store home pages. */
export function setStoreIdentityNetworkForTests(network: ConnectNetwork | undefined) {
  identityNetwork = network;
  identities.clear();
}

/** The store's own name and logo, read from its home page at most once a day; nothing when unreadable. */
export async function storeIdentity(hostname: string): Promise<StoreIdentity> {
  const known = identities.get(hostname);
  if (known && Date.now() - known.at < DAY_MS) return known;
  let identity: StoreIdentity = {};
  try {
    const page = await (identityNetwork ?? new ConnectNetwork({ timeoutMs: 3000 })).request(`https://${hostname}/`, [hostname], { headers: { accept: "text/html" }, truncateAt: 65_536 });
    identity = identityFromHtml(page.text, hostname);
  } catch {
    identity = {};
  }
  if (identities.size >= 500) identities.delete(identities.keys().next().value!);
  identities.set(hostname, { ...identity, at: Date.now() });
  return identity;
}

/** A verified partner's live home host (approved, verified site still valid), in any market. */
export async function verifiedPartnerHost(partnerId: string, marketId?: string) {
  const [row] = await db
    .select({ hostname: connectSites.hostname, name: businessProfiles.displayName, marketId: connectPartners.marketId })
    .from(connectPartners)
    .innerJoin(businessProfiles, eq(businessProfiles.id, connectPartners.businessId))
    .innerJoin(connectSites, eq(connectSites.partnerId, connectPartners.id))
    .where(and(eq(connectPartners.id, partnerId), eq(connectPartners.status, "APPROVED"), eq(connectSites.status, "VERIFIED"), gt(connectSites.validUntil, new Date()), ...(marketId ? [eq(connectPartners.marketId, marketId)] : [])))
    .orderBy(desc(connectSites.validUntil))
    .limit(1);
  return row;
}

/** The logo path a card shows (served by routes/connect.ts while the store is still shown). */
export const storeLogoPath = (source: "public" | "partner", id: string) => `/api/connect/store-logo/${source}/${id}`;

function money(price: UniversalCard["price"]) {
  if (!price) return undefined;
  const minor = BigInt(price.amountMinor), base = 10n ** BigInt(price.minorUnitScale);
  return `${minor / base}${price.minorUnitScale ? "." + (minor % base).toString().padStart(price.minorUnitScale, "0") : ""} ${price.currency}`;
}

const safeId = (raw: string) => raw.replace(/[^A-Za-z0-9_-]/gu, "-").slice(0, 60);

/** Pure: the store card. The chosen product comes first with the one primary button. */
export function storeCardSurface(input: { name: string; hostname: string; verified: boolean; logo?: string; cards: UniversalCard[]; chosenId: string; resultSetId: string; disclosure: string }): ComposedSurface {
  const shown = input.cards.slice(0, 6);
  return ComposedSurfaceSchema.parse({
    version: 1,
    label: `متجر ${input.name}`.slice(0, 80),
    size: "WIDE",
    state: "READY",
    testId: "connect-store-card",
    sections: [
      { type: "header", title: input.name.slice(0, 120), subtitle: input.verified ? "متجر موثّق في جاسم" : "متجر غير موثّق في جاسم", source: input.hostname.slice(0, 80), badge: { label: "الشراء في موقع المتجر", tone: "INFO" }, icon: "STORE" },
      ...(input.logo ? [{ type: "gallery" as const, label: `شعار ${input.name}`.slice(0, 80), items: [{ src: input.logo, alt: `شعار ${input.name}`.slice(0, 120) }] }] : []),
      {
        type: "options",
        label: `منتجات ${input.name}`.slice(0, 80),
        layout: "LIST",
        items: shown.map((card, index) => {
          const chosen = card.id === input.chosenId;
          const price = money(card.price);
          const action = card.externalActions[0];
          return {
            key: `store-item-${index}`,
            title: card.title.slice(0, 120),
            subtitle: price ?? "السعر غير معروف من الموقع",
            ...(price ? {} : { subtitleMuted: true }),
            ...(card.photo ? { image: { src: card.photo, alt: card.title.slice(0, 120) } } : {}),
            ...(chosen ? { highlighted: true, badge: { label: "اخترته", tone: "GOLD" as const } } : {}),
            ...(card.availability === "UNAVAILABLE" ? { facts: [{ label: "التوفر", value: "غير متاح وقت الفحص" }] } : {}),
            ...(action
              ? { actions: [{ kind: "EXTERNAL_LINK" as const, label: chosen ? "افتح صفحة الشراء في الموقع" : "اشترِ من الموقع", resultSetId: input.resultSetId, cardId: card.id, providerId: action.providerId.slice(0, 80), emphasis: chosen ? ("PRIMARY" as const) : ("SECONDARY" as const), actionId: "EXTERNAL_LINK" as const, testId: `connect-store-buy-${safeId(String(index))}` }] }
              : {}),
            testId: chosen ? "connect-store-chosen" : `connect-store-item-${index}`,
          };
        }),
      },
      { type: "notice", tone: "INFO", text: input.disclosure.slice(0, 700) },
    ],
  });
}

export type StoreView = { name: string; hostname: string; verified: boolean; logo?: string; cards: UniversalCard[]; disclosure: string };

const VERIFIED_DISCLOSURE = "الشراء والدفع في موقع المتجر نفسه، لا في جاسم. جاسم لا يرى طلبك هناك ولا يؤكده، ولا تُستحق عمولة من مجرد فتح الرابط.";

/** The store behind a result card, read again now; null when it is no longer shown in this market. */
export async function storeViewFor(market: ConnectMarket, card: UniversalCard): Promise<StoreView | null> {
  const { publicCatalogIdOf, publicStoreCards, UNVERIFIED_NOTICE } = await import("./public-catalog");
  const catalogId = publicCatalogIdOf(card.providerId);
  if (catalogId) {
    const store = await publicStoreCards(market, catalogId);
    if (!store?.cards.length) return null;
    const identity = await storeIdentity(store.hostname);
    return { name: identity.name ?? store.hostname, hostname: store.hostname, verified: false, ...(identity.logoUrl ? { logo: storeLogoPath("public", store.catalogId) } : {}), cards: store.cards, disclosure: UNVERIFIED_NOTICE };
  }
  if (!card.providerId || !/^[0-9a-f-]{36}$/u.test(card.providerId) || card.domain) return null;
  const partner = await verifiedPartnerHost(card.providerId, market.id);
  if (!partner) return null;
  const { discoverConnectCatalog } = await import("./partners");
  const payload = await discoverConnectCatalog(market, "", { businessIds: [card.providerId], folded: true });
  const cards = payload.cards.filter((entry) => entry.providerId === card.providerId && entry.externalActions.length === 1);
  if (!cards.length) return null;
  const identity = await storeIdentity(partner.hostname);
  return { name: partner.name, hostname: partner.hostname, verified: true, ...(identity.logoUrl ? { logo: storeLogoPath("partner", card.providerId) } : {}), cards, disclosure: VERIFIED_DISCLOSURE };
}

/** The conversation's latest live Connect result set (a later answer of another kind does not hide it). */
export async function latestConnectResults(conversationId: string, marketId: string) {
  const [row] = await db
    .select({ id: aiResultSets.id, query: aiResultSets.query })
    .from(aiResultSets)
    .where(and(eq(aiResultSets.conversationId, conversationId), eq(aiResultSets.marketId, marketId), sql`${aiResultSets.query} ->> 'kind' = 'CONNECT'`, or(isNull(aiResultSets.expiresAt), gt(aiResultSets.expiresAt, new Date()))))
    .orderBy(desc(aiResultSets.createdAt))
    .limit(1);
  if (!row) return undefined;
  const parsed = UniversalCardsPayloadSchema.safeParse(row.query.universalCards);
  return parsed.success ? { resultSetId: row.id, cards: parsed.data.cards } : undefined;
}

/** On search results: each card's «اشترِ من الموقع» opens the store card (sent as «اشترِ من الموقع رقم N»). */
export function connectStoreCardFlag(payload: { cards: UniversalCard[] }) {
  return connectStoreCardEnabled() && payload.cards.some((card) => card.externalActions.length === 1 && !card.domain) ? { connectStoreCard: true as const } : {};
}

export const newStoreResultSetId = () => randomUUID();
