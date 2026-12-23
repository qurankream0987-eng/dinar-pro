/**
 * Connect in-chat checkout (DINAR_CONNECT_INLINE_CHECKOUT): the store's own page, opened inside the
 * card when the store allows it to be framed; otherwise the separate window as before (#107).
 *
 *   - Money and card details go to the store directly: Jassim frames the store's page and reads
 *     nothing from it (cross-origin), keeps no card data and takes no payment.
 *   - The decision is the store's own headers (X-Frame-Options, CSP frame-ancestors), read server-side
 *     through the guarded Connect network at the moment the buyer taps; any doubt means the window.
 */
import type { ConnectNetwork } from "./network";

export function connectInlineCheckoutEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_INLINE_CHECKOUT?.trim().toLowerCase() === "true";
}

/** Pure: may a page with these headers be framed by `origin` (e.g. https://jassim.example)? */
export function framingAllowed(headers: { get(name: string): string | null }, origin: string): boolean {
  if (headers.get("x-frame-options")?.trim()) return false;
  const policies = (headers.get("content-security-policy") ?? "").split(",");
  for (const policy of policies) {
    const directive = policy.split(";").map((part) => part.trim()).find((part) => /^frame-ancestors(?:\s|$)/i.test(part));
    if (!directive) continue;
    const sources = directive.split(/\s+/).slice(1);
    let own: URL;
    try {
      own = new URL(origin);
    } catch {
      return false;
    }
    const ok = sources.some((source) => {
      if (source === "*" || source === "https:") return own.protocol === "https:";
      if (source.startsWith("'")) return false;
      try {
        const allowed = new URL(source.includes("://") ? source : `https://${source}`);
        if (allowed.protocol !== own.protocol) return false;
        if (allowed.hostname.startsWith("*.")) return own.hostname.endsWith(allowed.hostname.slice(1));
        return allowed.hostname === own.hostname;
      } catch {
        return false;
      }
    });
    if (!ok) return false;
  }
  return true;
}

/** The store page's own framing decision; a redirect, an error or a timeout means «not here». */
export async function storeAllowsFraming(network: ConnectNetwork, target: string, origin: string): Promise<boolean> {
  try {
    const url = new URL(target);
    const page = `${url.origin}${url.pathname}`;
    const response = await network.request(page, [url.hostname], { headers: { accept: "text/html" }, truncateAt: 1024 });
    return response.status === 200 && framingAllowed(response.headers, origin);
  } catch {
    return false;
  }
}
