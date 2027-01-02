import { liveConnectOrigins } from "./lib/live-call";
import { pdfReadEnabled } from "./lib/pdf-read/flag";
import { noteOpsSignal } from "./lib/ops-watch";
import { additionalAppOrigins } from "./lib/deployment-configuration";
import { SHEET_IMPORT_TYPES } from "@workspace/api-zod/catalog-import";
import { PHOTO_TYPES, ZIP_TYPE } from "./lib/catalog-import/photos";
import { catalogImportEnabled, sheetImportEnabled, sheetPhotosEnabled } from "./lib/catalog-import/flag";
import { acceptanceGate } from "./lib/acceptance-gate";
import express, { type Express, type Request } from "express";
import { installWhopBillingFromEnv, testWhopWebhookHandler, whopWebhookHandler } from "./lib/billing/whop";
import cookieParser from "cookie-parser";
import { randomUUID } from "node:crypto";
import { sessionMiddleware } from "./lib/auth";
import pinoHttp from "pino-http";
import router from "./routes";
import health from "./routes/health";
import { logger, serializeSafeError } from "./lib/logger";
import { reportServerError } from "./lib/monitoring";
import { createDevelopmentListingPhotoSuggestionProvider } from "./ai/groq-listing-photo-provider";
import { createSlotListingPhotoSuggestionProvider } from "./ai/quick-sell";
import { ListingImagePolicyReviewError } from "./ai/listing-image-policy-review";
import { createWebFrontend } from "./lib/web-frontend";
import { publicLinks, sharePage } from "./lib/share-pages";
import { googleClientId } from "./lib/google-identity";
import { uploadBucketUrl } from "./lib/s3ObjectStorage";
import { UPLOAD_RELAY_PATH, UPLOAD_RELAY_TYPES } from "./lib/upload-relay";
import { driverLocationSharingEnabled, firstPartyTrackingProvider } from "./lib/driver-location";
import { testPaymentsUntil } from "./lib/test-payments";
import { receiveWhopWebhook } from "./lib/whop/webhooks";
import { CONNECT_WEBHOOK_PATH, receiveConnectWebhook } from "./connect/webhook-receiver";
import { registerSemanticSearch } from "./ai/semantic-embeddings";

const app: Express = express();
registerSemanticSearch();
const listingPhotoSuggestionProvider =
  createSlotListingPhotoSuggestionProvider() ?? createDevelopmentListingPhotoSuggestionProvider();
if (listingPhotoSuggestionProvider)
  app.locals.listingPhotoSuggestionProvider = listingPhotoSuggestionProvider;
// Live courier position comes from the assigned driver's own device, only while that driver has
// started sharing; a test or a future provider may replace it before the app serves requests.
app.locals.orderTrackingProvider = {
  getSnapshot: (input: Parameters<typeof firstPartyTrackingProvider.getSnapshot>[0]) =>
    driverLocationSharingEnabled() ? firstPartyTrackingProvider.getSnapshot(input) : Promise.resolve(null),
};
// Replit routes requests through one trusted ingress proxy. Keep the hop count
// explicit; trusting every forwarded hop would let callers spoof their IP.
app.set("trust proxy", 1);

function normalizeOrigin(value: string | undefined) {
  if (!value) return undefined;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:")
      return undefined;
    return parsed.origin;
  } catch {
    return undefined;
  }
}

function firstForwardedValue(value: string | string[] | undefined) {
  const header = Array.isArray(value) ? value[0] : value;
  return header?.split(",")[0]?.trim() || undefined;
}

function expectedRequestOrigin(req: Request) {
  if (process.env.APP_ORIGIN) return normalizeOrigin(process.env.APP_ORIGIN);

  const forwardedHost = firstForwardedValue(req.headers["x-forwarded-host"]);
  const forwardedProto = firstForwardedValue(req.headers["x-forwarded-proto"]);
  if (
    process.env.TRUST_PROXY_ORIGIN === "true" &&
    forwardedHost &&
    (forwardedProto === "http" || forwardedProto === "https")
  ) {
    try {
      const forwarded = new URL(`${forwardedProto}://${forwardedHost}`);
      if (
        !forwarded.username &&
        !forwarded.password &&
        forwarded.pathname === "/" &&
        !forwarded.search &&
        !forwarded.hash
      )
        return forwarded.origin;
    } catch {
      // Ignore malformed proxy headers and fall back to the direct request origin.
    }
  }

  return normalizeOrigin(`${req.protocol}://${req.get("host")}`);
}

function replitOrigins() {
  const domains = [
    process.env.REPLIT_DEV_DOMAIN,
    ...(process.env.REPLIT_DOMAINS?.split(",") ?? []),
  ];
  return domains.flatMap((domain) => {
    const value = domain?.trim();
    if (!value) return [];
    const origin = normalizeOrigin(
      value.includes("://") ? value : `https://${value}`,
    );
    return origin ? [origin] : [];
  });
}

app.use(
  pinoHttp({
    logger,
    genReqId: () => randomUUID(),
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
      err: serializeSafeError,
    },
  }),
);
app.disable("x-powered-by");
// Acceptance only, when ACCEPTANCE_GATE_PASSWORD is set: the app's own domain is gated too.
app.use(acceptanceGate());

/**
 * The built SPA loads only its own modules, styles and API. Google Fonts is the one
 * declared external origin; images and recorded audio stay same-origin or blob/data.
 * Listing photos upload straight to the configured object store with a presigned PUT, so that
 * origin (and an explicit deployment allowlist) is added to connect-src and nothing else.
 */
const CONTENT_SECURITY_POLICY_DIRECTIVES = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' data: https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  // Replit Preview embeds the app in a platform-controlled frame. Keep the allowlist narrow;
  // X-Frame-Options cannot express it and would override this policy in older browsers.
  "frame-ancestors 'self' https://replit.com https://*.replit.com https://*.replit.dev",
];
/**
 * Replit Preview embeds the app in a platform-controlled frame, so development keeps that
 * narrow allowlist. A labelled staging/production deployment (Railway) is framed by itself only.
 * X-Frame-Options cannot express the allowlist and would override this policy in older browsers.
 */
function browserConnectOrigins() {
  const origins = new Set<string>();
  const configured = process.env.CSP_CONNECT_EXTRA_ORIGINS ?? "";
  for (const value of configured.split(",")) {
    const origin = normalizeOrigin(value.trim());
    if (origin) origins.add(origin);
  }
  if (process.env.OBJECT_STORAGE_PROVIDER === "s3") {
    const origin = normalizeOrigin(process.env.OBJECT_STORAGE_S3_ENDPOINT);
    if (origin) origins.add(origin);
    const bucket = uploadBucketUrl();
    if (bucket) origins.add(bucket.origin);
  }
  for (const origin of liveConnectOrigins()) origins.add(origin);
  return ["'self'", ...origins].join(" ");
}
/** Google Identity Services origins, allowed only when Google sign-in is configured. */
const GOOGLE_IDENTITY_ORIGIN = "https://accounts.google.com";
function withGoogleIdentity(directive: string) {
  if (!googleClientId()) return directive;
  if (directive.startsWith("script-src ")) return `${directive} ${GOOGLE_IDENTITY_ORIGIN}/gsi/client`;
  if (directive.startsWith("style-src ")) return `${directive} ${GOOGLE_IDENTITY_ORIGIN}/gsi/style`;
  return directive;
}
/** The payment form inside a chat card, allowed only where subscription billing is on. Card data stays in the provider's frame. */
function paymentFormOrigins() {
  const billing = process.env.DINAR_WHOP_BILLING_ENABLED?.trim().toLowerCase() === "true";
  const test = Boolean(testPaymentsUntil());
  if (!billing && !test) return undefined;
  const real = billing && process.env.DINAR_WHOP_ENVIRONMENT === "production";
  return { form: " https://cdn.whop.com", api: `${real ? " https://api.whop.com" : ""}${!real || test ? " https://sandbox-api.whop.com" : ""}` };
}
function contentSecurityPolicy() {
  const payment = paymentFormOrigins();
  const google = googleClientId() ? ` ${GOOGLE_IDENTITY_ORIGIN}/gsi/` : "";
  return [
    ...CONTENT_SECURITY_POLICY_DIRECTIVES.map(withGoogleIdentity).map((directive) => payment && directive.startsWith("script-src ") ? `${directive}${payment.form}` : directive).map((directive) =>
      directive.startsWith("frame-ancestors ") && (
        (process.env.NODE_ENV !== "development" && process.env.NODE_ENV !== "test") ||
        process.env.REPLIT_DEPLOYMENT !== undefined ||
        !["", "development", "test"].includes(process.env.DINAR_DEPLOYMENT_ENV?.trim().toLowerCase() ?? "")
      ) ? "frame-ancestors 'self'" : directive,
    ),
    `connect-src ${browserConnectOrigins()}${google}${payment?.api ?? ""}`,
    // In-chat checkout (DINAR_CONNECT_INLINE_CHECKOUT): a store's own https page may be framed in a
    // card; which store is decided per tap from that store's own headers. Off: as before.
    ...(process.env.DINAR_CONNECT_INLINE_CHECKOUT?.trim().toLowerCase() === "true"
      ? ["frame-src 'self' https:"]
      : google || payment ? [`frame-src${google}${payment?.form ?? ""}`] : []),
  ].join("; ");
}
const PERMISSIONS_POLICY = [
  "camera=(self)",
  "microphone=(self)",
  "geolocation=(self)",
  "payment=()",
  "usb=()",
  "interest-cohort=()",
].join(", ");

app.use((req, res, next) => {
  res.setHeader("X-Request-Id", String(req.id));
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Content-Security-Policy", contentSecurityPolicy());
  res.setHeader("Permissions-Policy", PERMISSIONS_POLICY);
  if (process.env.DINAR_DEPLOYMENT_ENV?.trim().toLowerCase() === "staging")
    res.setHeader("X-Robots-Tag", "noindex, nofollow, noarchive");
  if (process.env.NODE_ENV === "production")
    // Subdomain coverage stays opt-in: it is only safe once every subdomain of the approved
    // domain is HTTPS-only, and no approved domain inventory exists in this repository yet.
    res.setHeader(
      "Strict-Transport-Security",
      process.env.HSTS_INCLUDE_SUBDOMAINS === "true"
        ? "max-age=31536000; includeSubDomains"
        : "max-age=31536000",
    );
  if (!["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const origin = req.headers.origin;
    const normalizedOrigin = normalizeOrigin(origin);
    const expected = expectedRequestOrigin(req);
    const allowedOrigins = new Set(replitOrigins());
    if (expected) allowedOrigins.add(expected);
    for (const extra of additionalAppOrigins() ?? []) allowedOrigins.add(extra);
    const contentType = req.get("content-type")?.split(";")[0]?.trim().toLowerCase();
    const voiceTranscriptionUpload =
      ["/api/ai/voice-transcription", "/api/ai/voice-dictation"].includes(req.path) &&
      ["audio/webm", "audio/mp4", "audio/ogg", "audio/wav"].includes(contentType ?? "");
    // PDF-to-Product-Catalog: the merchant's PDF is the raw body (origin rules above still apply).
    // The catalog OCR intake (/api/catalog/documents) takes the file itself the same way; its route
    // bounds the size and the catalog parser validates the file.
    const catalogPdfUpload =
      req.method === "POST" &&
      (contentType === "application/pdf" || (sheetImportEnabled() && req.path === "/api/catalog-imports" && SHEET_IMPORT_TYPES.some((type) => type === contentType))) &&
      ((catalogImportEnabled() && req.path === "/api/catalog-imports") || req.path === "/api/catalog/documents" ||
        // «جاسم يقرأ PDF»: a PDF read into the user's own conversation (DINAR_PDF_READ).
        (pdfReadEnabled() && /^\/api\/ai\/conversations\/[^/]+\/documents$/u.test(req.path)));
    // Photos for a file under review, alone or in a ZIP; the route bounds and checks them (DINAR_SHEET_PHOTOS).
    const catalogPhotoUpload =
      req.method === "POST" && sheetPhotosEnabled() &&
      (contentType === ZIP_TYPE ? /^\/api\/catalog-imports(?:\/[^/]+\/photos)?$/u.test(req.path) : Object.hasOwn(PHOTO_TYPES, contentType ?? "") && /^\/api\/catalog-imports\/[^/]+\/photos$/u.test(req.path));
    // The file itself, on its way to its signed storage URL (lib/upload-relay.ts bounds it).
    const relayedUpload = req.method === "PUT" && req.path === UPLOAD_RELAY_PATH && UPLOAD_RELAY_TYPES.has(contentType ?? "");
    // RFC 8058 unsubscribe POSTs carry a signed token in the URL. The signature is
    // bound to the account's current email and the route accepts only the one-click body.
    const emailUnsubscribePost =
      req.method === "POST" &&
      req.path === "/api/email/unsubscribe" &&
      contentType === "application/x-www-form-urlencoded";
    // A provider webhook is authenticated by its signature, not by a browser origin or
    // cookie; its raw bytes must still reach the verifier unparsed.
    const signedWebhook = req.path === "/api/whop/webhooks" || req.path === "/api/billing/whop/webhook" || req.path === "/api/billing/whop-test/webhook" || CONNECT_WEBHOOK_PATH.test(req.path);
    if (
      (origin &&
        (!normalizedOrigin || !allowedOrigins.has(normalizedOrigin)) &&
        !emailUnsubscribePost) ||
      (req.headers["sec-fetch-site"] === "cross-site" && !emailUnsubscribePost) ||
      (!req.is("application/json") && !voiceTranscriptionUpload && !catalogPdfUpload && !catalogPhotoUpload && !relayedUpload && !emailUnsubscribePost && !signedWebhook)
    ) {
      res.status(403).json({ error: "طلب غير مسموح" });
      return;
    }
  }
  next();
});
// Whop signs the exact bytes it sends, so its webhook keeps a raw body (same 128 KB bound).
app.post("/api/billing/whop/webhook", express.raw({ type: "*/*", limit: "128kb" }), whopWebhookHandler);
app.post("/api/billing/whop-test/webhook", express.raw({ type: "*/*", limit: "128kb" }), testWhopWebhookHandler);
installWhopBillingFromEnv();
// Before the JSON parser: the signature covers the exact bytes and a re-serialized body fails.
app.post(
  "/api/whop/webhooks",
  express.raw({ type: "*/*", limit: "256kb" }),
  async (req, res, next) => {
    try {
      const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
      const result = await receiveWhopWebhook(raw, req.headers);
      res.status(result.status).json(result.body);
    } catch (error) {
      next(error);
    }
  },
);
// Connect PR-3: any integration's signed webhook; the signature covers the exact bytes (64 KB).
app.post("/api/connect/integrations/:id/webhooks", express.raw({ type: "*/*", limit: "64kb" }), async (req, res, next) => {
  try {
    const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
    const result = await receiveConnectWebhook(String(req.params.id), raw, req.headers);
    res.set("Cache-Control", "no-store").status(result.status).json(result.body);
  } catch (error) {
    next(error);
  }
});
app.use(express.json({ limit: "128kb" }));
app.use(express.urlencoded({ extended: true }));
// Zod 3 records one issue per failing array element (GHSA-mrhx-c7xc-m3w5): 128 KB of JSON can
// hold ~65k elements and ~24 MB of issues. The largest request array any schema allows is 250,
// so whole-body array elements are bounded before any route schema runs.
export const MAX_JSON_ARRAY_ELEMENTS = 2000;
function exceedsArrayBound(body: unknown) {
  let elements = 0;
  const pending: unknown[] = [body];
  while (pending.length) {
    const value = pending.pop();
    if (Array.isArray(value)) {
      elements += value.length;
      if (elements > MAX_JSON_ARRAY_ELEMENTS) return true;
      pending.push(...value);
    } else if (value && typeof value === "object") {
      pending.push(...Object.values(value));
    }
  }
  return false;
}
app.use((req, res, next) => {
  if (exceedsArrayBound(req.body)) {
    res.status(413).json({ error: "حجم البيانات المرسلة أكبر من المسموح" });
    return;
  }
  next();
});

app.use(cookieParser());
// Operational probes stay outside session lookup so liveness remains useful
// during database outages and readiness can report dependency failure itself.
app.use("/api", health);
app.use("/api", sessionMiddleware, router);
// Unknown API paths are always a JSON 404; previously only the payments simulation gate
// answered them, so enabling the simulation exposed Express's HTML 404.
app.use("/api", (_req, res) => {
  res.status(404).json({ error: "Not found" });
});
if (process.env.DINAR_WEB_DIST) app.use(createWebFrontend(process.env.DINAR_WEB_DIST, sharePage, publicLinks));
/** The single API error boundary; exported so its reporting can be exercised in isolation. */
export function apiErrorHandler(error: any, req: any, res: any, _next: any) {
  const imageReviewError =
    error instanceof ListingImagePolicyReviewError ? error : undefined;
  const status = imageReviewError
    ? imageReviewError.status
    : error.name === "ZodError" || error.type === "entity.parse.failed"
      ? 400
      : error.status || 500;
  // `expose: true` marks a deliberate, user-safe refusal (e.g. «provider not connected»): its
  // message and code are returned even for a 5xx, and it is not logged as a failure.
  const exposed = error.expose === true && typeof error.message === "string";
  if (status >= 500 && !exposed) {
    req.log.error({ err: error }, "API request failed");
    void reportServerError(error, req.id);
    noteOpsSignal("SERVER_ERROR");
  }
  res.status(status).json({
    error:
      imageReviewError
        ? imageReviewError.message
        : status === 400 && !exposed
        ? "تحقق من البيانات المدخلة"
        : status >= 500 && !exposed
          ? "تعذر إتمام العملية. حاول لاحقًا."
          : error.message,
    ...(imageReviewError ? { code: imageReviewError.code } : {}),
    ...(exposed && typeof error.code === "string" && /^[A-Z][A-Z0-9_]{2,63}$/.test(error.code) ? { code: error.code } : {}),
    ...(error.issues && status === 409 ? { issues: error.issues } : {}),
    // Merchant policy refusals carry their conflicts / missing scope so the review card can explain them.
    ...(exposed && (error.name === "MerchantPolicyError" || error.name === "MerchantPolicyViolation") && error.detail ? { detail: error.detail } : {}),
  });
}
app.use(apiErrorHandler);

export default app;
