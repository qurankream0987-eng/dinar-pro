/**
 * G-09 — provider-swappable web search. Adapters for the candidate providers behind the existing
 * SearchProvider seam (web-research.ts). Nothing here is active by default:
 *   - DINAR_WEB_SEARCH_ENABLED=true AND DINAR_WEB_SEARCH_PROVIDER set AND its credential present;
 *   - in a production deployment additionally DINAR_WEB_SEARCH_PRODUCTION_APPROVED=true (Owner G-AI2);
 *   - every call passes a daily request cap (DINAR_WEB_SEARCH_DAILY_LIMIT, default 100), counted in the
 *     database across restarts and replicas: a hard stop independent of the provider's own billing;
 *   - the same question within ten minutes is answered from memory and costs no request.
 * Errors never carry the URL, key or response body (a Google CSE key travels in the query string).
 * SEARXNG is a self-hosted, key-free option; the others are paid APIs that need Owner approval.
 */
import { and, desc, eq, gte } from "drizzle-orm";
import { db, embeddingUsageDaily } from "@workspace/db";
import { type DailyAllowance, WEB_SEARCH_USAGE } from "../lib/daily-allowance";
import { logger } from "../lib/logger";
import { answerImages } from "./answer-images";
import type { SearchHit, SearchProvider } from "./web-research";

export const SEARCH_PROVIDER_IDS = ["BRAVE", "TAVILY", "SEARXNG", "GOOGLE_CSE", "CLOUDFLARE"] as const;
export type SearchProviderId = (typeof SEARCH_PROVIDER_IDS)[number];
type Fetch = typeof fetch;

const strip = (value: unknown, max: number) =>
  String(value ?? "").replace(/<[^>]*>/g, "").replace(/&(?:amp|quot|#39|lt|gt);/g, (e) => ({ "&amp;": "&", "&quot;": '"', "&#39;": "'", "&lt;": "<", "&gt;": ">" })[e]!).replace(/\s+/g, " ").trim().slice(0, max);

function hits(items: unknown, map: (item: Record<string, unknown>) => SearchHit, limit: number): SearchHit[] {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map(map)
    .filter((hit) => /^https?:\/\//i.test(hit.url) && hit.title)
    .slice(0, limit);
}

async function json(fetchImpl: Fetch, url: string, init: RequestInit, provider: SearchProviderId): Promise<any> {
  let response: Response;
  try {
    response = await fetchImpl(url, init);
  } catch (error) {
    if ((init.signal as AbortSignal | undefined)?.aborted) throw error;
    throw new Error(`${provider} search request failed`);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`${provider} search returned HTTP ${response.status}`);
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`${provider} search returned an unreadable response`);
  }
}

export function braveSearchProvider(apiKey: string, fetchImpl: Fetch = fetch): SearchProvider {
  return {
    name: "BRAVE",
    async search(query, limit, signal) {
      const url = `https://api.search.brave.com/res/v1/web/search?${new URLSearchParams({ q: query, count: String(Math.min(limit, 20)), safesearch: "strict", ...(/[\u0600-\u06FF]/u.test(query) ? { search_lang: "ar" } : {}) })}`;
      const body = await json(fetchImpl, url, { method: "GET", headers: { Accept: "application/json", "X-Subscription-Token": apiKey }, signal }, "BRAVE");
      return hits(body?.web?.results, (item) => ({ url: String(item.url ?? ""), title: strip(item.title, 200), snippet: strip(item.description, 300) }), limit);
    },
  };
}

const imageList = (value: unknown) => (Array.isArray(value) ? value : []).flatMap((image) => {
  const url = typeof image === "string" ? image : (image as { url?: unknown } | null)?.url;
  const description = strip((image as { description?: unknown } | null)?.description, 120);
  return typeof url === "string" && url.startsWith("https://") ? [{ url, ...(description ? { description } : {}) }] : [];
}).slice(0, 12);

/** Pictures come in the same request, for the same one credit. */
export function tavilySearchProvider(apiKey: string, fetchImpl: Fetch = fetch, withImages = false): SearchProvider {
  return {
    name: "TAVILY",
    async search(query, limit, signal) {
      const body = await json(fetchImpl, "https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ query, max_results: Math.min(limit, 20), search_depth: "basic", include_answer: false, ...(withImages ? { include_images: true, include_image_descriptions: true } : {}) }),
        signal,
      }, "TAVILY");
      return hits(body?.results, (item) => ({ url: String(item.url ?? ""), title: strip(item.title, 200), snippet: strip(item.content, 300), ...(withImages ? { images: imageList(item.images) } : {}) }), limit);
    },
  };
}

export function searxngSearchProvider(baseUrl: string, fetchImpl: Fetch = fetch): SearchProvider {
  const base = baseUrl.replace(/\/+$/, "");
  return {
    name: "SEARXNG",
    async search(query, limit, signal) {
      const body = await json(fetchImpl, `${base}/search?${new URLSearchParams({ q: query, format: "json" })}`, { method: "GET", headers: { Accept: "application/json" }, signal }, "SEARXNG");
      return hits(body?.results, (item) => ({ url: String(item.url ?? ""), title: strip(item.title, 200), snippet: strip(item.content, 300) }), limit);
    },
  };
}

export function googleCseSearchProvider(apiKey: string, engineId: string, fetchImpl: Fetch = fetch): SearchProvider {
  return {
    name: "GOOGLE_CSE",
    async search(query, limit, signal) {
      const url = `https://www.googleapis.com/customsearch/v1?${new URLSearchParams({ key: apiKey, cx: engineId, q: query, num: String(Math.min(limit, 10)) })}`;
      const body = await json(fetchImpl, url, { method: "GET", headers: { Accept: "application/json" }, signal }, "GOOGLE_CSE");
      return hits(body?.items, (item) => ({ url: String(item.link ?? ""), title: strip(item.title, 200), snippet: strip(item.snippet, 300) }), limit);
    },
  };
}

/**
 * Cloudflare Web Search through the AI Gateway that already serves the chat: same account, token and
 * gateway, billed to its credits. The token needs Workers AI Read and AI Gateway Read.
 * DINAR_CLOUDFLARE_SEARCH_ENGINE picks the engine. The default is linkup: ceramic is the cheapest,
 * but its own FAQ says it covers English pages only (checked 2026-12-24).
 */
const CLOUDFLARE_ENGINES = ["linkup", "ceramic", "exa"] as const;
export function cloudflareSearchProvider(account: { accountId: string; token: string; gatewayId: string; engine: (typeof CLOUDFLARE_ENGINES)[number] }, fetchImpl: Fetch = fetch): SearchProvider {
  return {
    name: "CLOUDFLARE",
    async search(query, limit, signal) {
      const body = await json(fetchImpl, `https://api.cloudflare.com/client/v4/accounts/${account.accountId}/ai/websearch/`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${account.token}` },
        body: JSON.stringify({ query, provider: account.engine, limit: Math.min(limit, 10), options: { gateway: { id: account.gatewayId } } }),
        signal,
      }, "CLOUDFLARE");
      return hits(body?.items ?? body?.result?.items, (item) => ({ url: String(item.url ?? ""), title: strip(item.title, 200), snippet: strip(item.description, 300) }), limit);
    },
  };
}

/** The chat's own Cloudflare account, or undefined when the chat is not on Cloudflare or has no gateway. */
function cloudflareSearchAccount(env: NodeJS.ProcessEnv) {
  const accountId = /^https:\/\/api\.cloudflare\.com\/client\/v4\/accounts\/([0-9a-f]{32})\//iu.exec(env.DINAR_AI_BASE_URL?.trim() ?? "")?.[1];
  const token = env.DINAR_AI_API_KEY?.trim(), gatewayId = env.DINAR_AI_GATEWAY_ID?.trim();
  const engine = CLOUDFLARE_ENGINES.find((name) => name === (env.DINAR_CLOUDFLARE_SEARCH_ENGINE?.trim().toLowerCase() || "linkup"));
  return accountId && token && engine && gatewayId && /^[\w-]{1,64}$/u.test(gatewayId) ? { accountId, token, gatewayId, engine } : undefined;
}

const FIRST_SEARCH_MS = 4_000;
/** Asks `second` only when `first` fails, finds nothing, or is still silent after four seconds. */
export function withBackupSearch(first: SearchProvider, second: SearchProvider, firstMs = FIRST_SEARCH_MS): SearchProvider {
  return {
    name: first.name,
    async search(query, limit, signal) {
      try {
        const found = await first.search(query, limit, AbortSignal.any([signal, AbortSignal.timeout(firstMs)]));
        if (found.length) return found;
      } catch (error) {
        if (signal.aborted) throw error;
        logger.warn({ event: "web_search_backup_used", provider: first.name }, "web search moved to the backup provider");
      }
      return second.search(query, limit, signal);
    },
  };
}

function isProductionDeployment(env: NodeJS.ProcessEnv) {
  const label = env.DINAR_DEPLOYMENT_ENV?.trim().toLowerCase();
  return label === "production" || (env.NODE_ENV === "production" && !label);
}

export type SearchConfiguration =
  | { status: "DISABLED"; reason: "FLAG_OFF" | "NO_PROVIDER" | "UNKNOWN_PROVIDER" | "MISSING_CREDENTIAL" | "PRODUCTION_NOT_APPROVED" | "INVALID_ENDPOINT" }
  | { status: "READY"; provider: SearchProvider; dailyLimit: number };

/** Reads only names and presence; never returns or logs a credential. */
export function searchConfigurationFromEnv(env: NodeJS.ProcessEnv = process.env, fetchImpl: Fetch = fetch): SearchConfiguration {
  if (env.DINAR_WEB_SEARCH_ENABLED !== "true") return { status: "DISABLED", reason: "FLAG_OFF" };
  const id = env.DINAR_WEB_SEARCH_PROVIDER?.trim().toUpperCase();
  if (!id) return { status: "DISABLED", reason: "NO_PROVIDER" };
  if (!(SEARCH_PROVIDER_IDS as readonly string[]).includes(id)) return { status: "DISABLED", reason: "UNKNOWN_PROVIDER" };
  if (isProductionDeployment(env) && env.DINAR_WEB_SEARCH_PRODUCTION_APPROVED !== "true") return { status: "DISABLED", reason: "PRODUCTION_NOT_APPROVED" };
  const parsedLimit = Number(env.DINAR_WEB_SEARCH_DAILY_LIMIT ?? 100);
  const dailyLimit = Number.isInteger(parsedLimit) && parsedLimit >= 0 ? Math.min(parsedLimit, 100_000) : 100;
  const key = (name: string) => env[name]?.trim() || undefined;
  let provider: SearchProvider | undefined;
  switch (id as SearchProviderId) {
    case "BRAVE": { const k = key("DINAR_BRAVE_SEARCH_API_KEY"); provider = k ? braveSearchProvider(k, fetchImpl) : undefined; break; }
    case "TAVILY": { const k = key("DINAR_TAVILY_API_KEY"); provider = k ? tavilySearchProvider(k, fetchImpl, answerImages(env)) : undefined; break; }
    case "GOOGLE_CSE": { const k = key("DINAR_GOOGLE_CSE_API_KEY"), cx = key("DINAR_GOOGLE_CSE_ENGINE_ID"); provider = k && cx ? googleCseSearchProvider(k, cx, fetchImpl) : undefined; break; }
    case "CLOUDFLARE": {
      const account = cloudflareSearchAccount(env), brave = key("DINAR_BRAVE_SEARCH_API_KEY");
      if (!account) break;
      provider = cloudflareSearchProvider(account, fetchImpl);
      if (brave) provider = withBackupSearch(provider, braveSearchProvider(brave, fetchImpl));
      break;
    }
    case "SEARXNG": {
      const base = key("DINAR_SEARXNG_URL");
      if (!base) break;
      let url: URL;
      try { url = new URL(base); } catch { return { status: "DISABLED", reason: "INVALID_ENDPOINT" }; }
      // Plain http only for a private self-hosted instance outside production.
      if (url.protocol !== "https:" && (url.protocol !== "http:" || isProductionDeployment(env))) return { status: "DISABLED", reason: "INVALID_ENDPOINT" };
      provider = searxngSearchProvider(url.toString(), fetchImpl);
      break;
    }
  }
  return provider ? { status: "READY", provider, dailyLimit } : { status: "DISABLED", reason: "MISSING_CREDENTIAL" };
}

/** The last `days` days of web searches, newest first, for the admin report. */
export async function recentWebSearchUsage(days = 30, now = new Date()) {
  const since = new Date(now.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  return db.select({ day: embeddingUsageDaily.day, provider: embeddingUsageDaily.model, searches: embeddingUsageDaily.calls, refused: embeddingUsageDaily.limitedCalls })
    .from(embeddingUsageDaily).where(and(gte(embeddingUsageDaily.day, since), eq(embeddingUsageDaily.endpoint, WEB_SEARCH_USAGE))).orderBy(desc(embeddingUsageDaily.day), embeddingUsageDaily.model);
}

const CACHE_MS = 10 * 60_000;
const CACHE_SIZE = 200;
/** Repeated questions within ten minutes reuse the same results: in memory only, never stored. */
export function withShortCache(provider: SearchProvider, now: () => number = Date.now): SearchProvider {
  const entries = new Map<string, { at: number; hits: SearchHit[] }>();
  return {
    name: provider.name,
    async search(query, limit, signal) {
      const key = `${limit}|${query.trim().replace(/\s+/g, " ").toLowerCase()}`;
      const known = entries.get(key);
      if (known && now() - known.at < CACHE_MS) return known.hits;
      const hits = await provider.search(query, limit, signal);
      entries.delete(key);
      if (hits.length) {
        if (entries.size >= CACHE_SIZE) entries.delete(entries.keys().next().value!);
        entries.set(key, { at: now(), hits });
      }
      return hits;
    },
  };
}

/** Hard stop: a UTC-day request counter in front of any provider; with an allowance it holds across restarts too. */
export function withDailyLimit(provider: SearchProvider, dailyLimit: number, now: () => Date = () => new Date(), allowance?: DailyAllowance): SearchProvider & { usedToday(): number } {
  let day = "";
  let used = 0;
  return {
    name: provider.name,
    usedToday: () => used,
    async search(query, limit, signal) {
      const today = now().toISOString().slice(0, 10);
      if (today !== day) { day = today; used = 0; }
      if (used >= dailyLimit) throw new Error("web search daily limit reached");
      used += 1;
      if (allowance) {
        // When the shared count cannot be read, this process's own count above still caps the day.
        const allowed = await allowance(WEB_SEARCH_USAGE, provider.name, 1, dailyLimit, today).catch((error: unknown) => {
          logger.warn({ event: "web_search_usage_failed", code: error instanceof Error ? error.name : "UNKNOWN" }, "web search usage not recorded");
          return true;
        });
        if (!allowed) throw new Error("web search daily limit reached");
      }
      return provider.search(query, limit, signal);
    },
  };
}
