/**
 * «متاجر بانتظار المراجعة»: an admin's quick look, in the chat, at stores linked without verification
 * (DINAR_CONNECT_PUBLIC_PREVIEW). Each card shows the site and a few of its products as read from its
 * public page, with «اعرض للمشترين» and «ارفض». Anyone else gets nothing from this phrase.
 */
import { randomUUID } from "node:crypto";
import { connectPublicPreviewEnabled, publicCatalogQueue } from "../connect/public-catalog";
import { normalizeSearch } from "./search-context";
import type { ToolResult } from "./tool-registry";
import type { marketFor } from "../lib/markets";

type Market = Awaited<ReturnType<typeof marketFor>>;
const INTENT = /^(?:جاسم\s+)?(?:اعرض\s+|وريني\s+|راجع\s+)?(?:ال)?متاجر\s+(?:بانتظار|في\s+انتظار|تنتظر)\s+(?:ال)?مراجع[هة]$/u;

export function publicReviewIntent(message: string) {
  return INTENT.test(normalizeSearch(message).replace(/[؟?!.،]+$/u, "").trim());
}

export async function executePublicReviewTurn(input: { actorId?: string; market: Market; message: string }) {
  if (!connectPublicPreviewEnabled() || !input.actorId || !publicReviewIntent(input.message)) return null;
  const queue = await publicCatalogQueue({ id: input.actorId }, input.market).catch(() => null);
  if (!queue) return null;
  return {
    tool: "connectPublicReview",
    version: 1 as const,
    result: {
      kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), query: {}, listings: [],
      prompt: queue.length
        ? `${queue.length === 1 ? "متجر واحد" : `${queue.length} متاجر`} بانتظار نظرتك قبل أن تظهر للمشترين. افتح الموقع وبعض منتجاته، ثم اختر.`
        : "لا توجد متاجر بانتظار المراجعة الآن.",
      advice: { kind: "CLARIFICATION_REQUIRED", scope: "DINAR_INTERNAL", topic: "CONNECT", ...(queue.length ? { publicCatalogReview: queue } : {}) },
    } as ToolResult,
  };
}
