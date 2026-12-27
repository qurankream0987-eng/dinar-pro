/**
 * Single shared allowlist and link builders for Jassim push notifications.
 * Kept in behavioral parity with artifacts/dinar/public/push-links.js (verified by test).
 */
const UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
export const PUSH_UUID_RE = new RegExp(`^${UUID_PATTERN}$`, "i");

export const PUSH_FALLBACK_LINK = "/ai";
export const DEAL_INBOX_LINK = "/ai?openSurface=deals";
export const OFFERS_SURFACE_LINK = "/ai?openSurface=offers";
export const ORDERS_SURFACE_LINK = "/ai?openSurface=orders";
export const ADS_SURFACE_LINK = "/ai?openSurface=ads";
export const DELIVERIES_SURFACE_LINK = "/ai?openSurface=deliveries";
export const PLAN_SURFACE_LINK = "/ai?openSurface=plan";
export const CONNECT_SURFACE_LINK = "/ai?openSurface=connect";
export const ADMIN_SURFACE_LINK = "/ai?openSurface=admin";

export const SAFE_PUSH_LINK_PATTERNS: readonly RegExp[] = [
  /^\/ai$/,
  new RegExp(`^\\/ai\\?openSurface=deals(?:&inquiryId=${UUID_PATTERN})?$`),
  new RegExp(`^\\/ai\\?openSurface=orders(?:&orderId=${UUID_PATTERN})?$`),
  new RegExp(`^\\/ai\\?openSurface=ads(?:&adId=${UUID_PATTERN})?$`),
  /^\/ai\?openSurface=offers$/,
  /^\/ai\?openSurface=deliveries$/,
  /^\/ai\?openSurface=plan$/,
  new RegExp(`^\\/ai\\?openSurface=connect(?:&integrationId=${UUID_PATTERN})?$`),
  /^\/ai\?openSurface=admin$/,
  /^\/account$/,
  new RegExp(`^\\/offers\\/${UUID_PATTERN}$`),
];

function surfaceLink(base: string, param: string, id?: string): string {
  return id && PUSH_UUID_RE.test(id) ? `${base}&${param}=${id.toLowerCase()}` : base;
}

export function dealThreadLink(inquiryId?: string): string {
  return surfaceLink(DEAL_INBOX_LINK, "inquiryId", inquiryId);
}

export function orderSurfaceLink(orderId?: string): string {
  return surfaceLink(ORDERS_SURFACE_LINK, "orderId", orderId);
}

export function adsSurfaceLink(adId?: string): string {
  return surfaceLink(ADS_SURFACE_LINK, "adId", adId);
}

export function planSurfaceLink(): string {
  return PLAN_SURFACE_LINK;
}

export function connectSurfaceLink(integrationId?: string): string {
  return surfaceLink(CONNECT_SURFACE_LINK, "integrationId", integrationId);
}

export function adminSurfaceLink(): string {
  return ADMIN_SURFACE_LINK;
}

/** Only allowlisted same-origin app paths; anything else falls back to /ai. */
export function safeDeepLink(path: unknown): string {
  if (typeof path !== "string") return PUSH_FALLBACK_LINK;
  return SAFE_PUSH_LINK_PATTERNS.some((re) => re.test(path)) ? path : PUSH_FALLBACK_LINK;
}
