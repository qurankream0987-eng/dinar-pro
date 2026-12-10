/**
 * Jassim Ads — ad creative validation (Phase 2.2 of the roadmap).
 *
 * Pure and deterministic: no database, no network, no payment, no model. It answers one question for
 * the campaign engine and the advertiser dashboard: may this creative be attached to a campaign at
 * all? It never approves a creative for serving — moderation does that (AD-06).
 *
 * What it deliberately does not do:
 *   - it holds no commercial price, refund term or advertising policy;
 *   - the prohibited-claims list is EMPTY by default and is supplied by the caller from the owner's
 *     policy. Nothing is invented here;
 *   - it does not resize, fetch or inspect image bytes: the caller passes the facts it already has
 *     from upload (content type, size, dimensions), and unknown facts stay unknown.
 *
 * Bounds come from the placement itself: a placement that shows a photo (HERO, SIDEBAR — see
 * `promotion_products` and migration 0084) needs an image; a text placement does not.
 */

export type CreativeField = "title" | "body" | "destinationUrl" | "imageUrl" | "image";

export type CreativeIssue = {
  field: CreativeField;
  /** Stable code for tests and for the UI; the message is what the advertiser reads. */
  code: string;
  message: string;
};

export type CreativeImageFacts = {
  contentType: string;
  bytes: number;
  width?: number;
  height?: number;
};

export type AdCreativeInput = {
  title: string;
  body?: string;
  destinationUrl: string;
  imageUrl?: string;
  image?: CreativeImageFacts | null;
  /** `promotion_products.placement` value, for example HERO, SIDEBAR, SEARCH_AND_CHAT. */
  placement: string;
};

export type ProhibitedClaim = { pattern: string; label: string };

export type CreativeValidationOptions = {
  /** Owner-supplied policy. Empty means: no claim rule is enforced yet. */
  prohibitedClaims?: readonly ProhibitedClaim[];
};

export type CreativeValidationResult = {
  ok: boolean;
  issues: CreativeIssue[];
  /** What the preview and the campaign row should store: trimmed, collapsed, unchanged in meaning. */
  normalized: { title: string; body: string; destinationUrl: string; imageUrl: string | null };
};

export const AD_CREATIVE_LIMITS = {
  titleMin: 3,
  titleMax: 60,
  bodyMax: 240,
  urlMax: 500,
  imageMaxBytes: 5 * 1024 * 1024,
  imageMinEdge: 300,
  imageContentTypes: ["image/jpeg", "image/png", "image/webp"] as const,
} as const;

/** Placements that render a picture. Kept beside the validation so a new photo placement is one edit. */
const IMAGE_PLACEMENTS: ReadonlySet<string> = new Set(["HERO", "SIDEBAR"]);

/** Arabic letters, Arabic supplement, Latin letters, digits, and safe punctuation. */
const ALLOWED_TEXT = /^[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFFA-Za-z0-9\s\-_.,،؛;:!?؟٪%()'"«»/]+$/;
const URL_IN_TEXT = /(?:https?:\/\/|www\.)/i;
const PHONE_LIKE = /(?:\+?\d[\s-]?){7,}/;

const collapse = (value: unknown): string => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");
const raw = (value: unknown): string => (typeof value === "string" ? value : "");

function textIssues(field: CreativeField, value: string, min: number, max: number): CreativeIssue[] {
  const issues: CreativeIssue[] = [];
  const label = field === "title" ? "العنوان" : "النص";
  if (!value) {
    issues.push({ field, code: "REQUIRED", message: `${label} مطلوب.` });
    return issues;
  }
  if (value.length < min) issues.push({ field, code: "TOO_SHORT", message: `${label} أقصر من ${min} أحرف.` });
  if (value.length > max) issues.push({ field, code: "TOO_LONG", message: `${label} أطول من ${max} حرفًا.` });
  if (!ALLOWED_TEXT.test(value)) issues.push({ field, code: "CHARSET", message: `${label} يحتوي رموزًا غير مسموحة.` });
  if (/[<>]/.test(value)) issues.push({ field, code: "HTML", message: `${label} لا يقبل وسوم HTML.` });
  if (URL_IN_TEXT.test(value)) issues.push({ field, code: "URL_IN_TEXT", message: `${label} لا يحتوي رابطًا؛ ضع الرابط في حقل الوجهة.` });
  if (PHONE_LIKE.test(value)) issues.push({ field, code: "PHONE_IN_TEXT", message: `${label} لا يحتوي رقم هاتف أو وسيلة تواصل.` });
  return issues;
}

function urlIssue(field: "destinationUrl" | "imageUrl", value: string): CreativeIssue | null {
  const label = field === "destinationUrl" ? "رابط الوجهة" : "رابط الصورة";
  if (!value) return { field, code: "REQUIRED", message: `${label} مطلوب.` };
  if (value.length > AD_CREATIVE_LIMITS.urlMax) return { field, code: "TOO_LONG", message: `${label} أطول من المسموح.` };
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return { field, code: "MALFORMED", message: `${label} غير صالح.` };
  }
  if (parsed.protocol !== "https:") return { field, code: "INSECURE", message: `${label} يجب أن يبدأ بـ https.` };
  if (parsed.username || parsed.password) return { field, code: "CREDENTIALS", message: `${label} لا يحتوي بيانات دخول.` };
  const host = parsed.hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal"))
    return { field, code: "PRIVATE_HOST", message: `${label} لا يشير إلى شبكة داخلية.` };
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":"))
    return { field, code: "IP_HOST", message: `${label} يستخدم اسم نطاق، لا عنوان IP.` };
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host))
    return { field, code: "BAD_HOST", message: `${label} لا يحتوي اسم نطاق صالحًا.` };
  return null;
}

function imageIssues(input: AdCreativeInput): CreativeIssue[] {
  const issues: CreativeIssue[] = [];
  const needsImage = IMAGE_PLACEMENTS.has(input.placement);
  const imageUrl = raw(input.imageUrl);
  if (needsImage && !imageUrl) issues.push({ field: "imageUrl", code: "REQUIRED", message: "هذا الموضع يعرض صورة؛ أضف صورة الإعلان." });
  if (imageUrl) {
    const issue = urlIssue("imageUrl", imageUrl);
    if (issue) issues.push(issue);
  }
  const image = input.image;
  if (image) {
    if (!(AD_CREATIVE_LIMITS.imageContentTypes as readonly string[]).includes(image.contentType))
      issues.push({ field: "image", code: "IMAGE_TYPE", message: "صيغة الصورة يجب أن تكون JPEG أو PNG أو WebP." });
    if (!Number.isFinite(image.bytes) || image.bytes <= 0)
      issues.push({ field: "image", code: "IMAGE_EMPTY", message: "ملف الصورة فارغ." });
    else if (image.bytes > AD_CREATIVE_LIMITS.imageMaxBytes)
      issues.push({ field: "image", code: "IMAGE_TOO_LARGE", message: "حجم الصورة أكبر من 5 ميغابايت." });
    const edge = AD_CREATIVE_LIMITS.imageMinEdge;
    if (image.width !== undefined && image.width < edge)
      issues.push({ field: "image", code: "IMAGE_TOO_NARROW", message: `عرض الصورة أقل من ${edge} بكسل.` });
    if (image.height !== undefined && image.height < edge)
      issues.push({ field: "image", code: "IMAGE_TOO_SHORT", message: `ارتفاع الصورة أقل من ${edge} بكسل.` });
  }
  return issues;
}

function claimIssues(value: string, claims: readonly ProhibitedClaim[]): CreativeIssue[] {
  const issues: CreativeIssue[] = [];
  for (const claim of claims) {
    if (!claim.pattern) continue;
    let hit = false;
    try {
      hit = new RegExp(claim.pattern, "u").test(value);
    } catch {
      hit = value.includes(claim.pattern);
    }
    if (hit) issues.push({ field: "body", code: "PROHIBITED_CLAIM", message: `العبارة «${claim.label}» غير مسموحة في الإعلان.` });
  }
  return issues;
}

/** Validate one creative for one placement. `ok` is false when any issue exists. */
export function validateAdCreative(input: AdCreativeInput, options: CreativeValidationOptions = {}): CreativeValidationResult {
  const title = collapse(input.title);
  const body = collapse(input.body);
  const destinationUrl = raw(input.destinationUrl).trim();
  const imageUrl = collapse(input.imageUrl);

  const issues: CreativeIssue[] = [
    ...textIssues("title", title, AD_CREATIVE_LIMITS.titleMin, AD_CREATIVE_LIMITS.titleMax),
  ];
  if (body) {
    const bodyText = textIssues("body", body, 1, AD_CREATIVE_LIMITS.bodyMax);
    issues.push(...bodyText);
  }
  const destinationIssue = urlIssue("destinationUrl", destinationUrl);
  if (destinationIssue) issues.push(destinationIssue);
  issues.push(...imageIssues({ ...input, title, imageUrl }));
  issues.push(...claimIssues(`${title} ${body}`.trim(), options.prohibitedClaims ?? []));

  return {
    ok: issues.length === 0,
    issues,
    normalized: {
      title,
      body,
      destinationUrl,
      imageUrl: imageUrl || null,
    },
  };
}
