import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import {
  evaluateConversationScroll,
  isPinnedToBottom,
} from "../src/features/ai/conversation-scroll";
import { ConversationStageSteps } from "../src/features/ai/ConversationStageSteps";
import { StreamStatusBanner } from "../src/features/ai/StreamStatusBanner";

test("G-UX-01.1 Scroll anchor pauses auto-follow when user scrolls up EVEN while scrollHeight grows during streaming", () => {
  const decision = evaluateConversationScroll({
    previous: { top: 2000, height: 2800, client: 700 },
    current: { top: 1750, height: 3100, client: 700 }, // height grew +300px while user scrolled up 250px
    wasAutoFollowing: true,
    userScrolledRecently: false,
  });
  assert.equal(decision.autoFollow, false);
  assert.equal(decision.pinnedToBottom, false);
  assert.equal(decision.showJumpToLatest, true);
});

test("G-UX-01.2 Scroll anchor stays pinned when reader is near bottom and re-pins upon scrolling back down", () => {
  assert.equal(isPinnedToBottom({ top: 2340, height: 3100, client: 700 }), true);
  const repinned = evaluateConversationScroll({
    previous: { top: 1750, height: 3100, client: 700 },
    current: { top: 2360, height: 3100, client: 700 },
    wasAutoFollowing: false,
    userScrolledRecently: true,
  });
  assert.equal(repinned.autoFollow, true);
  assert.equal(repinned.showJumpToLatest, false);
});

test("G-UX-01.2b Only the reader moving up ends auto-follow; a touch while text arrives does not", () => {
  const at = (previous: number, top: number, height: number, was: boolean, recent = true) =>
    evaluateConversationScroll({ previous: { top: previous, height: 3000, client: 700 }, current: { top, height, client: 700 }, wasAutoFollowing: was, userScrolledRecently: recent }).autoFollow;
  assert.equal(at(2300, 2310, 3400, true), true, "touched, and 390px of text arrived");
  assert.equal(at(2300, 2260, 3000, true), false, "a small step up by hand is enough");
  assert.equal(at(2260, 2250, 3000, false), false, "still going up near the end");
  assert.equal(at(2260, 2290, 3000, false), true, "back down to the end");
  assert.equal(at(2300, 2200, 2900, true), true, "a thread that got shorter stays at its end");
});

test("G-UX-01.3 ConversationStageSteps renders honest RTL/LTR progress stages without exposing internal reasoning", () => {
  const searchingAr = renderToStaticMarkup(<ConversationStageSteps stage="searching" dir="rtl" />);
  assert.match(searchingAr, /data-stage="searching"/);
  assert.match(searchingAr, /جاسم يبحث في المصادر الحقيقية/);
  assert.match(searchingAr, /aria-current="step"/);

  const verifyingEn = renderToStaticMarkup(<ConversationStageSteps stage="verifying" dir="ltr" />);
  assert.match(verifyingEn, /without duplicating actions/);

  const offlineAr = renderToStaticMarkup(<ConversationStageSteps stage="offline" dir="rtl" />);
  assert.match(offlineAr, /انقطع الاتصال/);
});

test("G-UX-01.4 StreamStatusBanner renders offline/interrupted recovery banner with safe retry button", () => {
  const html = renderToStaticMarkup(
    <StreamStatusBanner
      phase="INTERRUPTED"
      onRetry={() => undefined}
      dir="rtl"
    />,
  );
  assert.match(html, /data-stream-phase="INTERRUPTED"/);
  assert.match(html, /تم حفظ الجزء الذي وصل بأمان/);
  assert.match(html, /إعادة المحاولة بأمان/);
});
