/**
 * Smart card engine closure: the card on screen only moves forward. A slow reply carrying an older
 * revision (overtaken by a newer one) never replaces the newer card.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { SMART_STORE_FIXTURES } from "@workspace/api-zod/smart-store-card-fixtures";
import { newerCard } from "../src/features/ai/smart-store/useLiveSmartStoreCard";

const at = (revision: number, cardId = "fx-food") => ({ ...SMART_STORE_FIXTURES.FOOD, cardId, revision });

test("SYNC-01 an older reply never replaces a newer card", () => {
  assert.equal(newerCard(at(3), at(2)).revision, 3);
  assert.equal(newerCard(at(3), at(4)).revision, 4);
  assert.equal(newerCard(at(3), at(3)).revision, 3, "the same revision (a stale 409 reply) is shown as is");
  // Replies arriving out of order: 4, then the late 2, then 5.
  let shown = at(1);
  for (const reply of [at(4), at(2), at(5)]) shown = newerCard(shown, reply);
  assert.equal(shown.revision, 5);
  assert.equal(newerCard(at(3), at(9, "another-card")).cardId, "fx-food", "another card never replaces this one");
});
