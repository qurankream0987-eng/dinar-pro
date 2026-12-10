/**
 * The eight JassimAI 1.0 conversation and Ads scenarios, driven through the engine and the stored
 * snapshot. Each turn restores the session from the message metadata, as a reload would.
 *
 * This is an engine + storage integration test. It is NOT HTTP and NOT a browser test: no server
 * is started and no database is used. Run:
 *   node --test test/task-session-scenarios.test.ts
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyTaskEvent,
  emptyTaskSession,
  taskCardContext,
  type TaskActor,
  type TaskContext,
  type TaskEvent,
  type TaskSessionState,
} from "../src/ai/task-session/task-session.ts";
import {
  storedTaskSessionFromMessages,
  withTaskSessionMetadata,
  type ConversationMessageRow,
} from "../src/ai/task-session/task-session-store.ts";
import { applyAdReviewEvent, emptyAdReview, mayServe, type AdReviewRecord } from "../src/lib/ads/moderation.ts";
import { aggregateCampaignReport, type AdDayRow } from "../src/lib/ads/reporting.ts";
import { classifyAdClicks, type AdClickFacts, type IvtPolicy } from "../src/lib/ads/invalid-traffic.ts";

const buyer: TaskActor = { actorId: "b1", role: "BUYER" };
const seller: TaskActor = { actorId: "s1", role: "SELLER", ownsListing: true };

/** One conversation: the latest stored snapshot is restored on every turn, as on reload. */
class Conversation {
  private rows: ConversationMessageRow[] = [];
  session: TaskSessionState;
  private clock = 0;
  readonly id: string;

  constructor(id = "conversation-1") {
    this.id = id;
    this.session = emptyTaskSession(id);
  }

  /** A turn: restore from storage, apply this actor's events, store with the assistant message. */
  turn(events: TaskEvent[], actor: TaskActor = buyer, context: TaskContext = {}): void {
    this.restore();
    for (const event of events) {
      const result = applyTaskEvent(this.session, event, actor, context);
      assert.equal(result.outcome.status, "APPLIED", `${event.type}: ${JSON.stringify(result.outcome)}`);
      this.session = result.state;
    }
    this.clock += 1;
    this.rows.push({
      id: `m-${this.clock}`,
      actor: "ASSISTANT",
      createdAt: new Date(Date.UTC(2026, 11, 1, 10, this.clock)),
      metadata: withTaskSessionMetadata({ turnStatus: "complete" }, this.session),
    });
  }

  /** Restore after a reload: the live object is thrown away and read back from the rows. */
  restore(): void {
    const restored = storedTaskSessionFromMessages(this.rows);
    this.session = restored ?? emptyTaskSession(this.id);
  }

  reject(event: TaskEvent, actor: TaskActor, code: string, context: TaskContext = {}): void {
    const result = applyTaskEvent(this.session, event, actor, context);
    assert.equal(result.outcome.status, "REJECTED", `${event.type} should be refused`);
    if (result.outcome.status === "REJECTED") assert.equal(result.outcome.code, code);
    assert.deepEqual(result.state, this.session, "a refusal changes nothing");
  }

  stage(): string | undefined {
    return taskCardContext(this.session)?.stage;
  }
}

test("SC-01 search → filter → compare → select", () => {
  const chat = new Conversation();
  chat.turn([{ type: "OPEN_TASK", kind: "SEARCH", title: "جوالات" }]);
  chat.turn([{ type: "ATTACH_RESULT_SET", resultSetId: "rs-1" }]);
  chat.turn([{ type: "REJECT_OPTION", optionId: "listing-used" }]);
  chat.turn([{ type: "APPLY_FILTER", label: "أقل من 300 دينار" }]);
  chat.turn([{ type: "COMPARE", optionIds: ["listing-a", "listing-b"] }]);
  assert.equal(chat.stage(), "COMPARE");
  const search = chat.session.activeTaskId!;
  chat.turn([{ type: "OPEN_TASK", kind: "PRODUCT_SELECTION", title: "جوال من المقارنة", facts: { listingId: "listing-b" } }]);
  chat.turn([{ type: "SELECT_OPTION", optionId: "listing-b" }]);
  chat.restore();
  assert.equal(chat.stage(), "SELECTED");
  assert.equal(chat.session.tasks.find((task) => task.taskId === search)!.facts.comparedIds, "listing-a,listing-b");
});

test("SC-02 select a product → relevant optional recommendations", () => {
  const chat = new Conversation();
  chat.turn([{ type: "OPEN_TASK", kind: "PRODUCT_SELECTION", title: "حذاء" }]);
  chat.turn([{ type: "SELECT_OPTION", optionId: "shoe-42" }]);
  chat.turn([{ type: "RECOMMEND", optionIds: ["shoe-42", "socks", "insole"] }]);
  chat.restore();
  assert.equal(chat.stage(), "RECOMMENDED");
  const task = chat.session.tasks.at(-1)!;
  assert.deepEqual(task.selectedIds, ["shoe-42"]);
  assert.equal(task.facts.recommendationIds, "socks,insole");
});

test("SC-03 seller listing → draft → preview → owner approval → published", () => {
  const chat = new Conversation();
  chat.turn([{ type: "OPEN_TASK", kind: "SELLER_LISTING", title: "دراجة" }], seller);
  chat.reject({ type: "REQUEST_PUBLICATION" }, seller, "STAGE_NOT_ALLOWED");
  chat.turn([{ type: "ADVANCE_STAGE", stage: "DRAFT" }], seller);
  chat.turn([{ type: "SET_FACT", key: "priceLabel", value: "120 دينار" }], seller);
  chat.turn([{ type: "ADVANCE_STAGE", stage: "PREVIEW" }], seller);
  chat.turn([{ type: "REQUEST_PUBLICATION" }], seller);
  assert.equal(taskCardContext(chat.session)!.pendingOwnerApproval, true);
  chat.restore();
  assert.equal(chat.stage(), "AWAITING_OWNER");
  chat.turn([{ type: "APPROVE_PUBLICATION" }], seller);
  chat.restore();
  assert.equal(chat.stage(), "PUBLISHED");
  assert.equal(chat.session.tasks.at(-1)!.pendingOwnerApproval, false);
});

test("SC-04 buyer inquiry → offer → seller accepts directly", () => {
  const chat = new Conversation();
  chat.turn([{ type: "OPEN_TASK", kind: "NEGOTIATION", title: "دراجة" }], buyer, { listingOwnerActorId: "s1" });
  chat.turn([{ type: "SEND_OFFER", amountMinor: 90000 }]);
  chat.restore();
  assert.equal(chat.stage(), "OFFER");
  chat.turn([{ type: "ACCEPT_TERMS" }], seller);
  chat.restore();
  assert.equal(chat.stage(), "AGREEMENT");
  assert.equal(chat.session.tasks.at(-1)!.facts.agreedMinor, "90000");
});

test("SC-05 buyer inquiry → offer → seller counteroffers → buyer accepts", () => {
  const chat = new Conversation();
  chat.turn([{ type: "OPEN_TASK", kind: "NEGOTIATION", title: "دراجة" }], buyer, { listingOwnerActorId: "s1" });
  chat.turn([{ type: "SEND_OFFER", amountMinor: 90000 }]);
  chat.turn([{ type: "SEND_COUNTEROFFER", amountMinor: 100000 }], seller);
  chat.restore();
  assert.equal(chat.stage(), "COUNTEROFFER");
  chat.turn([{ type: "ACCEPT_TERMS" }]);
  chat.restore();
  assert.equal(chat.stage(), "AGREEMENT");
  assert.equal(chat.session.tasks.at(-1)!.facts.agreedMinor, "100000");
});

test("SC-06 switch between two tasks and restore each one", () => {
  const chat = new Conversation();
  chat.turn([{ type: "OPEN_TASK", kind: "SEARCH", title: "جوالات" }]);
  chat.turn([{ type: "ATTACH_RESULT_SET", resultSetId: "rs-1" }]);
  chat.turn([{ type: "APPLY_FILTER", label: "أقل من 300" }]);
  const searchId = chat.session.activeTaskId!;
  chat.turn([{ type: "OPEN_TASK", kind: "SELLER_LISTING", title: "دراجة" }], seller);
  chat.turn([{ type: "ADVANCE_STAGE", stage: "DRAFT" }], seller);
  const listingId = chat.session.activeTaskId!;

  chat.restore();
  chat.turn([{ type: "SWITCH_TASK", taskId: searchId }]);
  assert.equal(chat.stage(), "FILTER");
  chat.restore();
  assert.equal(chat.stage(), "FILTER", "the switch survived the reload");
  chat.turn([{ type: "SWITCH_TASK", taskId: listingId }], seller);
  assert.equal(chat.stage(), "DRAFT");
  assert.equal(chat.session.tasks.length, 2);
});

test("SC-07 submit an ad → request changes → resubmit → approve", () => {
  const creative = {
    title: "حذاء رياضي أسود",
    body: "مقاس 42، تسليم سريع.",
    destinationUrl: "https://jassim.example/store/shoes",
    placement: "SEARCH_AND_CHAT",
  };
  const applied = (review: AdReviewRecord, event: Parameters<typeof applyAdReviewEvent>[1]) => {
    const result = applyAdReviewEvent(review, event);
    assert.equal(result.status, "APPLIED", JSON.stringify(result));
    return (result as { review: AdReviewRecord }).review;
  };
  let review = emptyAdReview("campaign-1");
  review = applied(review, { type: "SUBMIT", actorId: "adv-1", actorRole: "ADVERTISER", creative });
  review = applied(review, { type: "START_REVIEW", actorId: "rev-1", actorRole: "REVIEWER" });
  review = applied(review, {
    type: "REQUEST_CHANGES",
    actorId: "rev-1",
    actorRole: "REVIEWER",
    reason: "IMAGE_QUALITY",
    note: "الصورة غير واضحة.",
  });
  assert.equal(mayServe(review), false);
  review = applied(review, {
    type: "SUBMIT",
    actorId: "adv-1",
    actorRole: "ADVERTISER",
    creative: { ...creative, title: "حذاء رياضي أسود أصلي" },
  });
  review = applied(review, { type: "START_REVIEW", actorId: "rev-1", actorRole: "REVIEWER" });
  review = applied(review, { type: "APPROVE", actorId: "rev-1", actorRole: "REVIEWER" });
  assert.equal(mayServe(review), true);
});

test("SC-08 campaign reporting keeps valid and invalid clicks apart", () => {
  const policy: IvtPolicy = { windowSeconds: 60, maxClicksPerVisitor: 2, maxClicksPerIp: 5, minSecondsFromImpression: 2 };
  const at = (second: number) => new Date(Date.UTC(2026, 11, 1, 10, 0, second));
  const click = (id: string, second: number): AdClickFacts => ({
    clickId: id,
    campaignId: "campaign-1",
    visitorId: "v-1",
    ipHash: "ip-1",
    userAgentHash: "ua-1",
    at: at(second),
    impressionAt: at(-30),
  });
  const { valid, invalid } = classifyAdClicks([click("c1", 0), click("c2", 5), click("c3", 10)], policy);
  assert.equal(valid.length, 2);
  assert.equal(invalid.length, 1);

  const row = (invalidClicks: number): AdDayRow => ({
    campaignId: "campaign-1",
    day: "2026-12-01",
    impressions: 1000,
    clicks: 3,
    invalidClicks,
    spendMinor: 2500,
  });
  const report = aggregateCampaignReport("campaign-1", [row(invalid.length)]);
  assert.ok(!("error" in report));
  if ("error" in report) return;
  assert.equal(report.clicks, 3);
  assert.equal(report.validClicks, 2);
  assert.equal(report.invalidClicks, 1);
  assert.equal(report.ctrPercent, 0.2);
});
