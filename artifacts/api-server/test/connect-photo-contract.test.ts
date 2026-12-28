/**
 * A connected store's photo must survive the conversation read, not only the live stream: the read
 * answers through the generated contract, which drops any field the OpenAPI file does not name.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { GetAiConversationResponse } from "@workspace/api-zod";
import { UniversalCardsPayloadSchema } from "@workspace/api-zod/connect";

const photo = `/api/connect/store-photo/public/${randomUUID()}/${"a".repeat(24)}`;
const card = {
  version: 1, id: "public:store:0", kind: "EXTERNAL_PRODUCT", commerceMode: "EXTERNAL_REFERRAL", title: "Scarf", photo,
  providerId: "public:store", facts: [], price: null, availability: "AVAILABLE", checkedAt: null, sourceLabel: "example.com", disclosure: "d",
  externalActions: [{ kind: "EXTERNAL_LINK", providerId: "public:store", targetId: "public:store:0", intent: "VIEW_ON_PROVIDER", label: "Open" }],
};

test("a stored card keeps its photo when the conversation is read again", () => {
  const universalCards = UniversalCardsPayloadSchema.parse({ version: 1, cards: [card], note: "n" });
  const read = GetAiConversationResponse.parse({
    conversation: { id: randomUUID(), kind: "AI", title: "t", marketId: "JO", createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() },
    messages: [{
      id: randomUUID(), actor: "ASSISTANT", body: "b", createdAt: new Date().toISOString(),
      blocks: [{ type: "SURFACE", version: 1, payload: { resultSetId: randomUUID(), listings: [], surface: "CONNECT_RESULTS", universalCards } }],
    }],
  });
  const payload = read.messages[0]!.blocks![0]!.payload as { universalCards?: { cards: { photo?: string }[] } };
  assert.equal(payload.universalCards?.cards[0]?.photo, photo);
});
