import { CARD_REFERENCE_TOKEN_PATTERN } from "@workspace/api-zod/surface-composition";

type MessageLike = { role: string; blocks?: ReadonlyArray<{ payload?: unknown }> };

/**
 * The opaque reference of the card the user has in view when they write: the newest card in the
 * conversation, only when that card carries a reference (a result list). When the newest card is
 * anything else, nothing is sent and the server keeps its usual rule. The token is passed back
 * unchanged; the server checks it before using it for «الثاني» and never trusts it otherwise.
 */
export function latestCardReference(messages: readonly MessageLike[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!;
    if (message.role !== "ASSISTANT" || !message.blocks?.length) continue;
    for (let j = message.blocks.length - 1; j >= 0; j--) {
      const payload = message.blocks[j]!.payload as { card?: { referenceToken?: unknown } } | undefined;
      const token = payload?.card?.referenceToken;
      return typeof token === "string" && CARD_REFERENCE_TOKEN_PATTERN.test(token) ? token : undefined;
    }
  }
  return undefined;
}
