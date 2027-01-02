/**
 * Guest → account handoff: the decision taken once when an identity appears on a page, and
 * which server refusals end a handoff. Deterministic, no browser, no server.
 * Run: pnpm --filter @workspace/dinar run test:handoff
 *
 * The cases are the races seen in the registered-user browser journey (four stale 409s) and
 * the multi-account sequences around them.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { decideGuestHandoff, guestHandoffCards, EARLIER_MARKET_RESULTS_NOTE, historyOnlyTranscript, isFinalHandoffRejection } from "../src/features/ai/conversation-storage";
import type { AiMessage } from "../src/features/ai/ai-api";

const A = "user-a";
const B = "user-b";
const message = (id: string, role: "USER" | "ASSISTANT", body: string) => ({ id, role, body, createdAt: "2026-10-23T00:00:00.000Z" }) as unknown as AiMessage;
const guest = [message("g1", "USER", "ابحث عن لابتوب"), message("g2", "ASSISTANT", "وجدت عرضين")];
const own = [message("s1", "USER", "اشرح لي الطاقة الشمسية"), message("s2", "ASSISTANT", "الطاقة الشمسية…")];
const record = (fields: Record<string, unknown>) =>
  JSON.stringify({ marketId: "JO", handoffId: "8f0b1c2d-3e4f-4a5b-8c6d-7e8f9a0b1c2d", context: {}, ...fields });

test("an empty guest marker is not a handoff and is removed", () => {
  const decision = decideGuestHandoff({ userId: A, marketId: "JO", raw: record({ messages: [] }), cameFromGuest: true, localMessages: [] });
  assert.deepEqual(decision, { kind: "NONE", clearStored: true });
});

test("the guest transcript on screen at sign-in is captured once", () => {
  const decision = decideGuestHandoff({ userId: A, marketId: "JO", raw: record({ messages: guest }), cameFromGuest: true, localMessages: guest });
  assert.equal(decision.kind, "CAPTURE");
  assert.deepEqual(decision.kind === "CAPTURE" && decision.messages.map((item) => item.id), ["g1", "g2"]);
});

test("an account's own messages are never a guest transcript (the original 409s)", () => {
  // A signed-in page that did not come from a guest session, with the account's own turn on screen.
  const decision = decideGuestHandoff({ userId: A, marketId: "JO", raw: null, cameFromGuest: false, localMessages: own });
  assert.deepEqual(decision, { kind: "NONE", clearStored: false });
  // Even with a leftover empty marker in the tab.
  assert.deepEqual(decideGuestHandoff({ userId: A, marketId: "JO", raw: record({ messages: [] }), cameFromGuest: false, localMessages: own }), { kind: "NONE", clearStored: true });
});

test("reload during a pending handoff resumes it for the same account", () => {
  const decision = decideGuestHandoff({ userId: A, marketId: "JO", raw: record({ messages: guest, targetUserId: A }), cameFromGuest: false, localMessages: null });
  assert.equal(decision.kind, "CAPTURE");
});

test("user A logs out and user B logs in: A's pending handoff is discarded, not sent as B", () => {
  const decision = decideGuestHandoff({ userId: B, marketId: "JO", raw: record({ messages: guest, targetUserId: A }), cameFromGuest: false, localMessages: null });
  assert.deepEqual(decision, { kind: "NONE", clearStored: true });
});

test("B arriving after A on the same page does not inherit A's messages on screen", () => {
  // The page showed A (not a guest) just before B appeared: what is on screen is A's.
  const decision = decideGuestHandoff({ userId: B, marketId: "JO", raw: null, cameFromGuest: false, localMessages: own });
  assert.deepEqual(decision, { kind: "NONE", clearStored: false });
});

// Owner decision (Phase B): a conversation from another market keeps its words, never its
// commercial state. The pending action is offered again, never resumed by itself.
test("a guest transcript from the default market moves as words only, without the pending action", () => {
  const raw = record({ messages: guest, authIntent: { messageId: "g1", marketId: "JO" } });
  const decision = decideGuestHandoff({ userId: A, marketId: "KW", raw, cameFromGuest: false, localMessages: null });
  assert.equal(decision.kind, "CAPTURE_HISTORY_ONLY");
  if (decision.kind !== "CAPTURE_HISTORY_ONLY") return;
  assert.equal(decision.fromMarketId, "JO");
  assert.equal(decision.marketChosen, false);
  assert.equal(decision.pendingRequest, "ابحث عن لابتوب", "the request is offered, by its own words");
  assert.equal("saved" in decision, false, "no context, listing or continuation travels");
});

test("a chosen market the account could not adopt is reported as such", () => {
  const raw = record({ messages: guest, marketChosen: true });
  const decision = decideGuestHandoff({ userId: A, marketId: "KW", raw, cameFromGuest: false, localMessages: null });
  assert.equal(decision.kind === "CAPTURE_HISTORY_ONLY" && decision.marketChosen, true);
  assert.equal(decision.kind === "CAPTURE_HISTORY_ONLY" && decision.pendingRequest, undefined, "no pending action, nothing offered");
});

test("another market's record bound to someone else is never moved", () => {
  const raw = record({ messages: guest, targetUserId: B });
  assert.deepEqual(decideGuestHandoff({ userId: A, marketId: "KW", raw, cameFromGuest: false, localMessages: null }), { kind: "NONE", clearStored: true });
});

test("the history-only transcript drops every card and price and explains the move", () => {
  const withResults = [
    message("g1", "USER", "ابحث عن لابتوب"),
    { ...message("g2", "ASSISTANT", "وجدت عرضين بسعر 300 د.أ"), blocks: [{ type: "LISTING_RESULTS", version: 1, payload: { listings: [{ id: "l1" }] } }] } as unknown as AiMessage,
    { ...message("g3", "ASSISTANT", "يمكنك أيضًا المقارنة"), blocks: [] } as unknown as AiMessage,
  ];
  const ids = ["n1"];
  const transcript = historyOnlyTranscript({ messages: withResults, marketChosen: false, marketName: "الكويت", pendingRequest: "ابحث عن لابتوب", now: new Date("2026-11-29T00:00:00Z"), newId: () => ids.shift()! });
  assert.deepEqual(transcript.map((item) => item.blocks.length), [0, 0, 0, 0], "no card survives");
  assert.equal(transcript[1]!.body, EARLIER_MARKET_RESULTS_NOTE, "a reply that carried results keeps no price");
  assert.equal(transcript[2]!.body, "يمكنك أيضًا المقارنة", "a plain reply keeps its words");
  const notice = transcript[3]!;
  assert.equal(notice.role, "ASSISTANT");
  assert.match(notice.body, /سوق الكويت المرتبط بحسابك/);
  assert.match(notice.body, /لم أنفّذه بعد/);
  assert.doesNotMatch(notice.body, /اخترته/);
  // The sign-in card is left out; consecutive result replies collapse into one note.
  const authCard = { ...message("a1", "ASSISTANT", "سجّل دخولك من البطاقة أدناه"), blocks: [{ type: "SURFACE", version: 1, payload: { surface: "AUTH", listings: [] } }] } as unknown as AiMessage;
  const collapsed = historyOnlyTranscript({ messages: [withResults[0]!, withResults[1]!, { ...withResults[1]!, id: "g2b" }, authCard], marketChosen: false, marketName: "الكويت", newId: () => "n4" });
  assert.deepEqual(collapsed.map((item) => item.id), ["g1", "g2", "n4"]);
  // A price written as plain text (no card) is a market's price too.
  const plainPrice = historyOnlyTranscript({ messages: [message("p1", "ASSISTANT", "أرخص عرض بـ 30 د.ك"), message("p2", "ASSISTANT", "JOD 12 فقط"), message("p3", "ASSISTANT", "لديك 3 خيارات للمقارنة")].map((m) => ({ ...m, blocks: [] }) as AiMessage), marketChosen: false, marketName: "الكويت", newId: () => "n3" });
  assert.deepEqual(plainPrice.slice(0, 2).map((item) => item.body), [EARLIER_MARKET_RESULTS_NOTE, "لديك 3 خيارات للمقارنة"], "two priced replies in a row: one note");
  const chosen = historyOnlyTranscript({ messages: withResults, marketChosen: true, marketName: "الكويت", newId: () => "n2" });
  assert.match(chosen.at(-1)!.body, /السوق الذي اخترته غير متاح لحسابك/);
  assert.doesNotMatch(chosen.at(-1)!.body, /كنت تريد/);
});

test("unreadable storage is cleared, never trusted", () => {
  assert.deepEqual(decideGuestHandoff({ userId: A, marketId: "JO", raw: "{not json", cameFromGuest: false, localMessages: null }), { kind: "NONE", clearStored: true });
});

test("final server refusals end a handoff; transient failures stay retryable", () => {
  for (const status of [400, 403, 404, 409, 422]) assert.equal(isFinalHandoffRejection({ status }), true, String(status));
  for (const status of [401, 408, 429, 500, 502, 503]) assert.equal(isFinalHandoffRejection({ status }), false, String(status));
  assert.equal(isFinalHandoffRejection(new TypeError("Failed to fetch")), false, "offline is retryable");
});

test("the trial links never enter the account they open; what was said around them still does", () => {
  const links = [message("t1", "USER", "أعطني حسابات التجربة"), message("t2", "ASSISTANT", "- [ادخل كمشترٍ](https://example.test/api/auth/trial/abc)")];
  assert.deepEqual(decideGuestHandoff({ userId: A, marketId: "JO", raw: record({ messages: links }), cameFromGuest: true, localMessages: links }), { kind: "NONE", clearStored: true });
  const both = [...guest, ...links];
  const decision = decideGuestHandoff({ userId: A, marketId: "JO", raw: record({ messages: both }), cameFromGuest: false, localMessages: null });
  assert.deepEqual(decision.kind === "CAPTURE" && decision.messages.map((item) => item.id), ["g1", "g2"]);
});

test("the search card moves by its listing ids, without the ad and without its prices", () => {
  const reply = { ...guest[1]!, blocks: [{ type: "LISTING_RESULTS", version: 1, payload: { listings: [{ id: "l1", unitPrice: "5" }, { id: "ad", isSponsored: true }], searchState: { search: "لابتوب", filters: [] } } }] } as unknown as AiMessage;
  assert.deepEqual(guestHandoffCards([guest[0]!, reply], ["g1", "g2"]), [{ messageId: "g2", resourceIds: ["l1"], searchState: { search: "لابتوب", filters: [] } }]);
  assert.deepEqual(guestHandoffCards([guest[0]!, reply], ["g1"]), []);
});
