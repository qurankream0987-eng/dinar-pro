import type { AiMessage, AiUiBlock } from "./ai-api";

/**
 * G3 Frontend Conversation, Reading Loop & Dual-Channel Streaming UX helpers.
 *
 * Strictly presentation & client state reconciliation:
 * - Never creates a parallel AI orchestrator or alters server protocols.
 * - Preserves all canonical IDs (`id`, `resultSetId`, `surfaceId`, `clientMessageId`).
 * - Prevents duplicate cards/messages, preserves partial valid content on interruption,
 *   and isolates mixed Arabic/English/numeric runs for clean RTL/LTR rendering.
 */

export type StreamUxPhase =
  | "IDLE"
  | "INITIAL_LOADING"
  | "ACTIVE_STREAMING"
  | "WAITING_FOR_CARDS"
  | "CARD_HYDRATING"
  | "COMPLETED"
  | "INTERRUPTED"
  | "RECOVERABLE_ERROR"
  | "NON_RECOVERABLE_ERROR";

export function canonicalBlockKey(block: AiUiBlock, fallbackIndex: number): string {
  const card = block.payload?.card as { surfaceId?: string } | undefined;
  if (card?.surfaceId && card.surfaceId.trim()) return `surface:${card.surfaceId.trim()}`;
  if (block.payload?.resultSetId && block.payload.resultSetId.trim()) {
    return `${block.type}:${block.payload.resultSetId.trim()}`;
  }
  return `${block.type}:idx:${fallbackIndex}`;
}

/**
 * Deduplicates blocks while preserving original order: if a newer update for the same
 * canonical card key arrives, it updates that card in place instead of creating a duplicate.
 */
export function dedupeBlocks(blocks: AiUiBlock[]): AiUiBlock[] {
  const indexByKey = new Map<string, number>();
  const result: AiUiBlock[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i]!;
    const key = canonicalBlockKey(block, i);
    const existingIdx = indexByKey.get(key);
    if (existingIdx !== undefined) {
      result[existingIdx] = block;
    } else {
      indexByKey.set(key, result.length);
      result.push(block);
    }
  }
  return result;
}

/**
 * Merges a streaming text delta without duplicating if the exact chunk was already replayed
 * at the end or if a full-body snapshot is delivered.
 */
export function mergeStreamDelta(currentBody: string, delta: string): string {
  if (!delta) return currentBody;
  if (!currentBody) return delta;
  // Guard only against multi-word full-body replay snapshots, never single repeated tokens (e.g. "ها" + "ها").
  if (delta.length >= 12 && /\s/.test(delta) && delta === currentBody) return currentBody;
  return currentBody + delta;
}

/**
 * Atomically replaces the temporary streaming turn with the authoritative server `complete`
 * payload (with deduplicated blocks) and guarantees no duplicate message IDs remain.
 */
export function reconcileCompletedTurn(
  current: AiMessage[],
  localUserId: string,
  localAssistantId: string,
  serverUser: AiMessage,
  serverAssistant: AiMessage,
  extraBlocks?: AiUiBlock[],
): AiMessage[] {
  const rawBlocks = serverAssistant.blocks?.length ? serverAssistant.blocks : (extraBlocks ?? []);
  const finalAssistant: AiMessage = { ...serverAssistant, blocks: dedupeBlocks(rawBlocks) };
  const seen = new Set<string>();
  const next: AiMessage[] = [];
  for (const msg of current) {
    const mapped =
      msg.id === localUserId
        ? { ...(msg.fromCard ? { fromCard: msg.fromCard } : {}), ...serverUser }
        : msg.id === localAssistantId
          ? finalAssistant
          : msg;
    if (seen.has(mapped.id)) continue;
    seen.add(mapped.id);
    next.push(mapped);
  }
  return next;
}

/**
 * The page keeps its own copy of the messages while people talk; the server's re-read after each turn
 * says where an earlier price offer stands now. Only that card's state is taken from it: a cancelled,
 * sent or passed review never keeps a live button, and nothing else on screen moves.
 */
export function withOfferStates(local: AiMessage[], server: AiMessage[] | undefined): AiMessage[] {
  if (!server?.length) return local;
  const read = new Map(server.map((message) => [message.id, message]));
  let changed = false;
  const next = local.map((message) => {
    const now = read.get(message.id);
    if (!now || now === message || now.blocks.length !== message.blocks.length) return message;
    let moved = false;
    const blocks = message.blocks.map((block, index) => {
      const fresh = now.blocks[index];
      if (block.type !== "SURFACE" || fresh?.type !== "SURFACE" || !block.payload.negotiation || !fresh.payload.negotiation) return block;
      if (JSON.stringify(block.payload.negotiation) === JSON.stringify(fresh.payload.negotiation)) return block;
      moved = true;
      return { ...block, payload: { ...block.payload, negotiation: fresh.payload.negotiation } } as AiUiBlock;
    });
    // The line under the card is the same step's receipt: it says what became of it, not that it still waits.
    const receipts = now.receipts?.length && message.receipts?.length && JSON.stringify(now.receipts) !== JSON.stringify(message.receipts) ? now.receipts : undefined;
    if (!moved && !receipts) return message;
    changed = true;
    return { ...message, blocks, ...(receipts ? { receipts } : {}) };
  });
  return changed ? next : local;
}

/**
 * On stream interruption or error: preserves any valid partial assistant text already streamed
 * instead of silently discarding it; removes only an empty placeholder bubble.
 */
export function preserveInterruptedTurn(
  current: AiMessage[],
  localAssistantId: string,
): { messages: AiMessage[]; preservedPartial: boolean } {
  let preservedPartial = false;
  const messages: AiMessage[] = [];
  for (const msg of current) {
    if (msg.id !== localAssistantId) {
      messages.push(msg);
      continue;
    }
    if (msg.body.trim().length > 0) {
      preservedPartial = true;
      messages.push({ ...msg, turnStatus: "uncertain" });
    }
  }
  return { messages, preservedPartial };
}

export function deriveStreamUxState(input: {
  streaming: boolean;
  stage: "uploading" | "understanding" | "searching" | "searchingWeb" | null;
  hasPartialBody: boolean;
  hasPendingVerification: boolean;
  hasInterruptedPartial: boolean;
  hasError: boolean;
  canRetry: boolean;
}): StreamUxPhase {
  if (input.hasPendingVerification) return "RECOVERABLE_ERROR";
  if (input.streaming) {
    if (input.stage === "searching" || input.stage === "searchingWeb") return "WAITING_FOR_CARDS";
    if (input.hasPartialBody) return "ACTIVE_STREAMING";
    return "INITIAL_LOADING";
  }
  if (input.hasInterruptedPartial) return "INTERRUPTED";
  if (input.hasError) return input.canRetry ? "RECOVERABLE_ERROR" : "NON_RECOVERABLE_ERROR";
  return "IDLE";
}

export type BidiSegment = { text: string; isolateLtr: boolean };

/**
 * Isolates embedded Latin/SKU/currency/phone tokens (e.g., `iPhone 16 Pro`, `ORD-2026-99`,
 * `349.500 KWD`, `+965 5000 0000`) inside Arabic text so RTL punctuation never reorders them,
 * while leaving bare standalone Arabic/Latin numerals (e.g. `2015`) untouched for native UBA.
 * Does NOT alter, normalize, or translate any Arabic or dialectal character.
 */
const LTR_EMBEDDED_RUN =
  /(?:\+\d[\d\s-]{5,}|\d[\d.,]*\s*(?:[A-Z]{2,4}|px|ms|GB|TB|MB|kg|km|cm|mm)\b|[A-Za-z][A-Za-z0-9_./+-]*(?:\s+[A-Za-z0-9_./+-]+)*)/gu;

export function segmentBidiText(text: string): BidiSegment[] {
  if (!text) return [];
  const hasArabic = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/u.test(text);
  if (!hasArabic) return [{ text, isolateLtr: false }];

  const segments: BidiSegment[] = [];
  let last = 0;
  for (const match of text.matchAll(LTR_EMBEDDED_RUN)) {
    const idx = match.index ?? 0;
    const token = match[0];
    if (idx > last) {
      segments.push({ text: text.slice(last, idx), isolateLtr: false });
    }
    segments.push({ text: token, isolateLtr: true });
    last = idx + token.length;
  }
  if (last < text.length) {
    segments.push({ text: text.slice(last), isolateLtr: false });
  }
  return segments.length ? segments : [{ text, isolateLtr: false }];
}
