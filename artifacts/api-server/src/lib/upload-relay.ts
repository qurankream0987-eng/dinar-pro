/**
 * Files go from the browser straight to the bucket with a short-lived signed URL. When the browser is
 * not let through (the bucket has no cross-origin rule for this site, or a network blocks the storage
 * host) it sends the same file here, and it is passed on to that same signed URL. The signed URL is the
 * permission: only this deployment's own bucket is ever contacted, and the bucket checks the signature
 * and its expiry. Nothing is kept in memory or on disk, and each upload's own checks still follow.
 */
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Request, Response } from "express";
import { uploadBucketUrl } from "./s3ObjectStorage";

export const UPLOAD_RELAY_PATH = "/api/account/uploads";
export const UPLOAD_URL_HEADER = "x-upload-url";
export const UPLOAD_RELAY_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "application/pdf", "video/mp4", "video/webm", "video/quicktime"]);
/** The largest file any upload accepts (a chat video). */
const MAX_BYTES = 25 * 1024 * 1024;
const TIMEOUT_MS = 60_000;

/** The signed URL, when it is a PUT ticket for a private object of this deployment's bucket. */
export function relayTarget(value: string | undefined, env: NodeJS.ProcessEnv = process.env): URL | undefined {
  const bucket = uploadBucketUrl(env);
  if (!value || !bucket) return undefined;
  let url: URL;
  try { url = new URL(value); } catch { return undefined; }
  if (url.origin !== bucket.origin || url.username || url.password || !url.pathname.startsWith(bucket.pathname)) return undefined;
  if (/%2e|%2f|%5c/iu.test(url.pathname) || !url.searchParams.get("X-Amz-Signature")) return undefined;
  return url;
}

export function relayUpload(req: Request, res: Response): void {
  const type = req.get("content-type")?.split(";")[0]?.trim().toLowerCase() ?? "";
  const size = Number(req.get("content-length"));
  const target = relayTarget(req.get(UPLOAD_URL_HEADER));
  const refuse = (status: number, error: string) => {
    if (res.headersSent) return;
    // The rest of the body is not read.
    res.set("Connection", "close").status(status).json({ error });
  };
  if (!target || !UPLOAD_RELAY_TYPES.has(type)) return refuse(400, "تعذر تجهيز رفع الملف.");
  if (!Number.isInteger(size) || size < 1) return refuse(411, "تعذر تجهيز رفع الملف.");
  if (size > MAX_BYTES) return refuse(413, "حجم الملف أكبر من المسموح.");
  const upstream = (target.protocol === "https:" ? httpsRequest : httpRequest)(target, {
    method: "PUT",
    headers: { "Content-Type": type, "Content-Length": size },
    timeout: TIMEOUT_MS,
  }, (answer) => {
    answer.resume();
    const status = answer.statusCode ?? 502;
    if (status >= 200 && status < 300) { res.status(204).end(); return; }
    req.log?.warn({ status }, "upload_relay_refused");
    refuse(502, "تعذر رفع الملف. حاول مرة أخرى.");
  });
  upstream.on("timeout", () => upstream.destroy(new Error("timeout")));
  upstream.on("error", (error: NodeJS.ErrnoException) => {
    req.log?.warn({ code: error.code ?? error.message }, "upload_relay_failed");
    refuse(502, "تعذر رفع الملف. حاول مرة أخرى.");
  });
  // The browser went away: nothing half-sent is kept.
  req.on("aborted", () => upstream.destroy());
  req.pipe(upstream);
}
