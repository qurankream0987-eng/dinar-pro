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
import { and, desc, eq, gte, lt, sql } from "drizzle-orm";
import { db, embeddingUsageDaily } from "@workspace/db";
import { logger } from "../lib/logger";
import type { SearchHit, SearchProvider } from "./web-research";

export const SEARCH_PROVIDER_IDS = ["BRAVE", "TAVILY", "SEARXNG", "GOOGLE_CSE"] as const;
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

export function tavilySearchProvider(apiKey: string, fetchImpl: Fetch = fetch): SearchProvider {
  return {
    name: "TAVILY",
    async search(query, limit, signal) {
      const body = await json(fetchImpl, "https://api.tavily.com/search", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ query, max_results: Math.min(limit, 20), search_depth: "basic", include_answer: false }),
        signal,
      }, "TAVILY");
      return hits(body?.results, (item) => ({ url: String(item.url ?? ""), title: strip(item.title, 200), snippet: strip(item.content, 300) }), limit);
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
    case "TAVILY": { const k = key("DINAR_TAVILY_API_KEY"); provider = k ? tavilySearchProvider(k, fetchImpl) : undefined; break; }
    case "GOOGLE_CSE": { const k = key("DINAR_GOOGLE_CSE_API_KEY"), cx = key("DINAR_GOOGLE_CSE_ENGINE_ID"); provider = k && cx ? googleCseSearchProvider(k, cx, fetchImpl) : undefined; break; }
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

/** The endpoint name web searches are counted under in embedding_usage_daily (counts only, one row per day). */
export const WEB_SEARCH_USAGE = "WEB_SEARCH";
/** Takes one request from today's allowance; false when it is spent. Throws when the count cannot be read. */
export type DailyAllowance = (provider: string, day: string, limit: number) => Promise<boolean>;

/** One atomic statement, so parallel requests and several replicas can never pass the cap together. */
export const databaseAllowance: DailyAllowance = async (provider, day, limit) => {
  if (limit < 1) return false;
  const taken = await db.insert(embeddingUsageDaily).values({ day, endpoint: WEB_SEARCH_USAGE, model: provider, calls: 1 }).onConflictDoUpdate({
    target: [embeddingUsageDaily.day, embeddingUsageDaily.endpoint, embeddingUsageDaily.model],
    set: { calls: sql`${embeddingUsageDaily.calls} + 1`, updatedAt: new Date() },
    setWhere: lt(embeddingUsageDaily.calls, limit),
  }).returning({ calls: embeddingUsageDaily.calls });
  if (taken.length) return true;
  await db.update(embeddingUsageDaily).set({ limitedCalls: sql`${embeddingUsageDaily.limitedCalls} + 1` })
    .where(and(eq(embeddingUsageDaily.day, day), eq(embeddingUsageDaily.endpoint, WEB_SEARCH_USAGE), eq(embeddingUsageDaily.model, provider)));
  return false;
};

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
        const allowed = await allowance(provider.name, today, dailyLimit).catch((error: unknown) => {
          logger.warn({ event: "web_search_usage_failed", code: error instanceof Error ? error.name : "UNKNOWN" }, "web search usage not recorded");
          return true;
        });
        if (!allowed) throw new Error("web search daily limit reached");
      }
      return provider.search(query, limit, signal);
    },
  };
}
