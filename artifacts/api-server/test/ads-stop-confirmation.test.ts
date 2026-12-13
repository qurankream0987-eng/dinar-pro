/**
 * Jassim Ads — D7: a stop confirmation is bound and short-lived.
 *
 * Pure and deterministic: the clock and the message rows are passed in. No database, no route.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ADS_PENDING_STOP_KEY,
  ADS_PENDING_STOP_TTL_MINUTES,
  adsPendingStopAfterStop,
  adsPendingStopConsumed,
  adsPendingStopFor,
  adsPendingStopFromMessages,
} from "../src/ai/task-session/ads-stop-confirmation.ts";

const at = (iso: string): Date => new Date(iso);
const now = at("2026-12-12T10:20:00.000Z");

const row = (input: { id: string; createdAt: string; pending?: unknown }) => ({
  id: input.id,
  createdAt: at(input.createdAt),
  metadata: input.pending === undefined ? null : { [ADS_PENDING_STOP_KEY]: input.pending },
});

const confirmed = adsPendingStopFor({
  conversationId: "conv-1",
  campaignId: "campaign-a",
  title: "حملة أ",
  now: at("2026-12-12T10:15:00.000Z"),
});

test("ADS-STOP-01: a fresh request in this conversation is pending, with its campaign", () => {
  const lookup = adsPendingStopFromMessages(
    [row({ id: "m2", createdAt: "2026-12-12T10:15:00.000Z", pending: confirmed })],
    { conversationId: "conv-1", now },
  );
  assert.equal(lookup.status, "PENDING");
  if (lookup.status === "PENDING") assert.equal(lookup.pending.campaignId, "campaign-a");
});

test("ADS-STOP-02: the confirmation expires, and the answer says so instead of stopping", () => {
  const old = adsPendingStopFor({
    conversationId: "conv-1",
    campaignId: "campaign-a",
    title: "حملة أ",
    now: new Date(now.getTime() - (ADS_PENDING_STOP_TTL_MINUTES + 1) * 60_000),
  });
  const lookup = adsPendingStopFromMessages(
    [row({ id: "m2", createdAt: "2026-12-11T09:00:00.000Z", pending: old })],
    { conversationId: "conv-1", now },
  );
  assert.equal(lookup.status, "EXPIRED");
});

test("ADS-STOP-03: a request from another conversation is never read as this one's", () => {
  const lookup = adsPendingStopFromMessages(
    [row({ id: "m2", createdAt: "2026-12-12T10:15:00.000Z", pending: confirmed })],
    { conversationId: "conv-2", now },
  );
  assert.equal(lookup.status, "NONE");
});

test("ADS-STOP-04: a record written before the binding rule (no conversation id) is refused", () => {
  const legacy = { campaignId: "campaign-a", title: "حملة أ", requestedAt: "2026-12-12T10:15:00.000Z" };
  const lookup = adsPendingStopFromMessages(
    [row({ id: "m2", createdAt: "2026-12-12T10:15:00.000Z", pending: legacy })],
    { conversationId: "conv-1", now },
  );
  assert.equal(lookup.status, "NONE");
});

test("ADS-STOP-05: an old message cannot answer for a new campaign", () => {
  const stopA = adsPendingStopFor({
    conversationId: "conv-1",
    campaignId: "campaign-a",
    title: "حملة أ",
    now: at("2026-12-12T10:10:00.000Z"),
  });
  // The seller opens campaign B after the question; the confirmation still names campaign A.
  const lookup = adsPendingStopFromMessages(
    [
      row({ id: "m4", createdAt: "2026-12-12T10:19:00.000Z" }),
      row({ id: "m2", createdAt: "2026-12-12T10:10:00.000Z", pending: stopA }),
    ],
    { conversationId: "conv-1", now },
  );
  assert.equal(lookup.status, "PENDING");
  if (lookup.status === "PENDING") assert.equal(lookup.pending.campaignId, "campaign-a");
});

test("ADS-STOP-06: unreadable records are skipped, and the newest readable one wins", () => {
  const newer = adsPendingStopFor({
    conversationId: "conv-1",
    campaignId: "campaign-b",
    title: "حملة ب",
    now: at("2026-12-12T10:18:00.000Z"),
  });
  const older = adsPendingStopFor({
    conversationId: "conv-1",
    campaignId: "campaign-a",
    title: "حملة أ",
    now: at("2026-12-12T10:12:00.000Z"),
  });
  const lookup = adsPendingStopFromMessages(
    [
      row({ id: "m3", createdAt: "2026-12-12T10:18:00.000Z", pending: newer }),
      row({ id: "m2", createdAt: "2026-12-12T10:12:00.000Z", pending: older }),
      row({ id: "m1", createdAt: "2026-12-12T10:05:00.000Z", pending: { campaignId: 42 } }),
    ],
    { conversationId: "conv-1", now },
  );
  assert.equal(lookup.status, "PENDING");
  if (lookup.status === "PENDING") assert.equal(lookup.pending.campaignId, "campaign-b");
});

test("ADS-STOP-07: no request at all is reported as none, never as a pending stop", () => {
  assert.equal(adsPendingStopFromMessages([], { conversationId: "conv-1", now }).status, "NONE");
  assert.equal(
    adsPendingStopFromMessages([row({ id: "m1", createdAt: "2026-12-12T10:00:00.000Z" })], {
      conversationId: "conv-1",
      now,
    }).status,
    "NONE",
  );
});

test("ADS-STOP-08 (D7): a stop that changed a placement consumes the confirmation", () => {
  const consumed = adsPendingStopAfterStop({ pending: confirmed, stoppedCount: 2, now });
  assert.ok(consumed, "a successful stop writes a consumed record");
  assert.equal(consumed!.consumedAt, now.toISOString());
  assert.equal(consumed!.campaignId, "campaign-a", "the campaign stays bound");
  assert.equal(consumed!.conversationId, "conv-1", "the conversation stays bound");
  const lookup = adsPendingStopFromMessages(
    [row({ id: "m3", createdAt: "2026-12-12T10:20:00.000Z", pending: consumed })],
    { conversationId: "conv-1", now },
  );
  assert.equal(lookup.status, "CONSUMED");
});

test("ADS-STOP-09 (D7): the same confirmation cannot be replayed", () => {
  const consumed = adsPendingStopAfterStop({ pending: confirmed, stoppedCount: 1, now })!;
  // The asking message and the stop answer are both in the history: the newest record governs.
  const lookup = adsPendingStopFromMessages(
    [
      row({ id: "m3", createdAt: "2026-12-12T10:20:00.000Z", pending: consumed }),
      row({ id: "m2", createdAt: "2026-12-12T10:15:00.000Z", pending: confirmed }),
    ],
    { conversationId: "conv-1", now },
  );
  assert.equal(lookup.status, "CONSUMED", "a second yes finds a used confirmation");
  assert.notEqual(lookup.status, "PENDING");
});

test("ADS-STOP-10 (D7): a consumed confirmation from another conversation is never read", () => {
  const consumed = adsPendingStopAfterStop({ pending: confirmed, stoppedCount: 1, now })!;
  const lookup = adsPendingStopFromMessages(
    [row({ id: "m3", createdAt: "2026-12-12T10:20:00.000Z", pending: consumed })],
    { conversationId: "conv-2", now },
  );
  assert.equal(lookup.status, "NONE");
});

test("ADS-STOP-11 (D7): a consumed confirmation stays bound to its own campaign", () => {
  const consumed = adsPendingStopAfterStop({ pending: confirmed, stoppedCount: 1, now })!;
  const lookup = adsPendingStopFromMessages(
    [row({ id: "m3", createdAt: "2026-12-12T10:20:00.000Z", pending: consumed })],
    { conversationId: "conv-1", now },
  );
  assert.equal(lookup.status, "CONSUMED");
  if (lookup.status === "CONSUMED") {
    assert.equal(lookup.pending.campaignId, "campaign-a");
    assert.notEqual(lookup.pending.campaignId, "campaign-b");
  }
});

test("ADS-STOP-12 (D7): a stop that changed nothing does not consume the confirmation", () => {
  assert.equal(adsPendingStopAfterStop({ pending: confirmed, stoppedCount: 0, now }), null);
  // Nothing was written, so the original request is still answerable.
  const lookup = adsPendingStopFromMessages(
    [row({ id: "m2", createdAt: "2026-12-12T10:15:00.000Z", pending: confirmed })],
    { conversationId: "conv-1", now },
  );
  assert.equal(lookup.status, "PENDING");
});

test("ADS-STOP-13 (D7): a consumed confirmation stays CONSUMED after the TTL, never PENDING again", () => {
  const old = adsPendingStopConsumed(
    adsPendingStopFor({
      conversationId: "conv-1",
      campaignId: "campaign-a",
      title: "حملة أ",
      now: new Date(now.getTime() - (ADS_PENDING_STOP_TTL_MINUTES + 1) * 60_000),
    }),
    now,
  );
  const lookup = adsPendingStopFromMessages(
    [row({ id: "m3", createdAt: "2026-12-11T09:00:00.000Z", pending: old })],
    { conversationId: "conv-1", now },
  );
  assert.equal(lookup.status, "CONSUMED");
});
