/**
 * Pictures in general answers (DINAR_ANSWER_IMAGES, off by default). A search result may carry a few picture
 * addresses. The model only sees short names (i1, i2…) and may put one beside an idea in a ```dinar-ideas block;
 * the server swaps the name for its own signed path. The browser never contacts the other site, and only an
 * address that a search returned can be fetched: the signature makes this no open proxy.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { checkUrl, fetchPublic } from "./web-reader";
import type { SearchHit } from "./web-research";

export const answerImages = (env: NodeJS.ProcessEnv = process.env) =>
  env.DINAR_ANSWER_IMAGES?.trim().toLowerCase() === "true" && (env.SESSION_SECRET?.length ?? 0) >= 32;

export type AnswerImage = { ref: string; url: string; site: string; page: string; description?: string };
const MAX_IMAGES = 10;
const MAX_PER_PAGE = 3;
const MAX_URL = 600;
/** Marks of the site itself, never of the thing searched for. */
const DECORATION = /\.svg(?:$|\?)|logo|icon|sprite|avatar|banner|placeholder|pixel|badge|flag/iu;

export function imagesOf(hits: readonly SearchHit[]): AnswerImage[] {
  const seen = new Set<string>();
  return hits.flatMap((hit) => {
    const site = new URL(hit.url).hostname.replace(/^www\./u, "");
    return (hit.images ?? []).filter(({ url }) => {
      if (url.length > MAX_URL || DECORATION.test(url) || seen.has(url) || !checkUrl(url).ok) return false;
      seen.add(url);
      return true;
    }).slice(0, MAX_PER_PAGE).map((image) => ({ url: image.url, site, page: hit.title.slice(0, 100), ...(image.description ? { description: image.description.slice(0, 120) } : {}) }));
  }).slice(0, MAX_IMAGES).map((image, index) => ({ ref: `i${index + 1}`, ...image }));
}

/** Told only together with pictures, so other turns do not pay for it. */
export const IDEAS_RULE =
  "If the user wants product, gift, place or design ideas, you may show them with ONE fenced block of strict JSON inside conversationalReply: ```dinar-ideas {\"title\":\"…\",\"items\":[{\"name\":\"…\",\"why\":\"…\",\"price\":\"…\",\"image\":\"i1\"}]}``` with 2-6 items. image is a ref from `images` whose page or description clearly shows that item; leave it out when none does. price only as a page states it, with its currency. Never write an image address yourself.";

const sign = (encoded: string) => createHmac("sha256", process.env.SESSION_SECRET!).update(`answer-image\0${encoded}`).digest("base64url").slice(0, 32);
export const ANSWER_IMAGE_PATH = "/api/ai/answer-images/";
export const answerImagePath = (url: string) => {
  const encoded = Buffer.from(url).toString("base64url");
  return `${ANSWER_IMAGE_PATH}${encoded}.${sign(encoded)}`;
};
/** The address inside a token this server signed, else undefined. */
export function answerImageUrl(token: string): string | undefined {
  const [encoded, signature, extra] = token.split(".");
  if (!encoded || !signature || extra !== undefined || encoded.length > MAX_URL * 2) return undefined;
  const expected = Buffer.from(sign(encoded));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given) ? Buffer.from(encoded, "base64url").toString("utf8") : undefined;
}

/** Puts the real paths in; whatever else the model wrote as an image or a source is dropped. */
export function withAnswerImages(reply: string, images: readonly AnswerImage[]): string {
  return reply.replace(/```dinar-ideas[ \t]*\n?([\s\S]*?)```/gu, (whole, code: string) => {
    let card: any;
    try { card = JSON.parse(code); } catch { return whole; }
    if (!card || !Array.isArray(card.items)) return whole;
    const items = card.items.map((item: any) => {
      if (!item || typeof item !== "object") return item;
      const { image, site: _site, ...rest } = item;
      const found = images.find(({ ref }) => ref === image);
      return found ? { ...rest, image: answerImagePath(found.url), site: found.site } : rest;
    });
    return `\`\`\`dinar-ideas\n${JSON.stringify({ ...card, items })}\n\`\`\``;
  });
}

/** Signed paths are for the page only; in the model's history they would be paid for on every turn. */
export const withoutImagePaths = (text: string) =>
  text.includes(ANSWER_IMAGE_PATH) ? text.replace(/,?"image":"\/api\/ai\/answer-images\/[^"]*"/gu, "") : text;

/** The type by the file's own first bytes; anything else, SVG and HTML included, is refused. */
export function imageType(body: Buffer): string | undefined {
  const text = body.subarray(0, 12).toString("latin1");
  if (text.startsWith("\xFF\xD8\xFF")) return "image/jpeg";
  if (text.startsWith("\x89PNG\r\n\x1A\n")) return "image/png";
  if (text.startsWith("GIF8")) return "image/gif";
  if (text.startsWith("RIFF") && text.slice(8) === "WEBP") return "image/webp";
  return text.slice(4) === "ftypavif" ? "image/avif" : undefined;
}

let running = 0;
const MAX_RUNNING = 12;
export async function readAnswerImage(token: string): Promise<{ type: string; body: Buffer } | "NOT_FOUND" | "BUSY"> {
  const url = answerImageUrl(token);
  if (!url) return "NOT_FOUND";
  if (running >= MAX_RUNNING) return "BUSY";
  running += 1;
  try {
    const read = await fetchPublic(url, "image/avif,image/webp,image/png,image/jpeg,image/gif");
    const type = read.ok ? imageType(read.body) : undefined;
    return read.ok && type ? { type, body: read.body } : "NOT_FOUND";
  } finally { running -= 1; }
}
