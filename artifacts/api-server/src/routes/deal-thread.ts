import { Readable } from "node:stream";
import { Router } from "express";
import { and, eq } from "drizzle-orm";
import { db, messages } from "@workspace/db";
import { requireAuth } from "../lib/auth";
import { dealThreadEnabled } from "../lib/deal-thread";
import { dealPhotoFile } from "../lib/deal-photos";
import { inquiryForParty } from "../lib/inquiries";
import { ObjectStorageService } from "../lib/objectStorage";

const ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const MESSAGE_ID = /^inq-[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** Deal thread PR-3: a sealed photo, served only to the buyer and the seller of its thread. */
export function createDealThreadRouter() {
  const router = Router();
  const storage = new ObjectStorageService();
  const notFound = (res: import("express").Response): void => { res.status(404).json({ error: "الصورة غير موجودة" }); };

  router.get("/inquiries/:inquiryId/messages/:messageId/photo", requireAuth, async (req, res): Promise<void> => {
    const inquiryId = String(req.params.inquiryId ?? "");
    const messageId = String(req.params.messageId ?? "");
    if (!dealThreadEnabled() || !ID.test(inquiryId) || !MESSAGE_ID.test(messageId)) return notFound(res);
    const inquiry = await inquiryForParty(req.actor!.id, inquiryId);
    if (!inquiry) return notFound(res);
    const [message] = await db
      .select({ metadata: messages.metadata })
      .from(messages)
      .where(and(eq(messages.id, messageId), eq(messages.conversationId, inquiry.threadConversationId)));
    const objectPath = message?.metadata?.photoPath;
    const file = typeof objectPath === "string" ? await dealPhotoFile(objectPath, storage) : undefined;
    if (!file) return notFound(res);
    const response = await storage.downloadObject(file, 0);
    res.status(response.status);
    response.headers.forEach((value, key) => res.setHeader(key, value));
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (response.body) Readable.fromWeb(response.body as import("node:stream/web").ReadableStream<Uint8Array>).pipe(res);
    else res.end();
  });

  return router;
}

export default createDealThreadRouter();
