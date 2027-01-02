/**
 * G3 Conversation Continuity, Reading Loop, Dual-Channel Streaming & Arabic Bidi unit tests.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import {
  dedupeBlocks,
  deriveStreamUxState,
  mergeStreamDelta,
  preserveInterruptedTurn,
  reconcileCompletedTurn,
  segmentBidiText,
  withOfferStates,
  type StreamUxPhase,
} from "../src/features/ai/stream-ux";
import { StreamStatusBanner } from "../src/features/ai/StreamStatusBanner";
import { RichText } from "../src/features/ai/RichText";
import type { AiMessage, AiUiBlock } from "../src/features/ai/ai-api";

const render = (node: React.ReactElement) =>
  renderToStaticMarkup(<Router ssrPath="/">{node}</Router>);

const makeMsg = (overrides: Partial<AiMessage>): AiMessage => ({
  id: "m-1",
  role: "ASSISTANT",
  body: "",
  blocks: [],
  createdAt: "2026-12-01T12:00:00Z",
  ...overrides,
});

const makeBlock = (resultSetId: string, surfaceId?: string, label = "بطاقة"): AiUiBlock =>
  ({
    type: "SURFACE",
    payload: {
      resultSetId,
      surface: "PURCHASE_REVIEW",
      card: surfaceId ? { surfaceId } : undefined,
      displaySurface: { label },
      listings: [],
    },
  }) as unknown as AiUiBlock;

test("G3.1 dedupeBlocks prevents duplicate cards and updates existing card in place", () => {
  const b1 = makeBlock("rs-1", "surf-1", "النسخة 1");
  const b2 = makeBlock("rs-2", "surf-2", "بطاقة ثانية");
  const b1Updated = makeBlock("rs-1", "surf-1", "النسخة 2");

  const deduped = dedupeBlocks([b1, b2, b1Updated]);
  assert.equal(deduped.length, 2);
  assert.equal((deduped[0]!.payload as { displaySurface?: { label?: string } }).displaySurface?.label, "النسخة 2");
  assert.equal((deduped[1]!.payload as { displaySurface?: { label?: string } }).displaySurface?.label, "بطاقة ثانية");
});

test("G3.2 mergeStreamDelta appends progressive chunks and prevents identical full-body replay", () => {
  let body = "";
  body = mergeStreamDelta(body, "مرحباً ");
  body = mergeStreamDelta(body, "بك في جاسم.");
  assert.equal(body, "مرحباً بك في جاسم.");
  // Full replay must not duplicate
  assert.equal(mergeStreamDelta(body, "مرحباً بك في جاسم."), "مرحباً بك في جاسم.");
});

test("G3.3 reconcileCompletedTurn replaces draft cleanly without duplicating messages or cards", () => {
  const localUser = makeMsg({ id: "local-u-1", role: "USER", body: "ابحث عن سماعات" });
  const localAssistant = makeMsg({ id: "local-assistant-1", role: "ASSISTANT", body: "جاري البحث..." });
  const serverUser = makeMsg({ id: "srv-u-1", role: "USER", body: "ابحث عن سماعات" });
  const b1 = makeBlock("rs-1", "surf-1");
  const serverAssistant = makeMsg({ id: "srv-a-1", role: "ASSISTANT", body: "إليك النتائج.", blocks: [b1, b1] });

  const next = reconcileCompletedTurn(
    [localUser, localAssistant],
    localUser.id,
    localAssistant.id,
    serverUser,
    serverAssistant,
  );
  assert.equal(next.length, 2);
  assert.equal(next[0]!.id, "srv-u-1");
  assert.equal(next[1]!.id, "srv-a-1");
  assert.equal(next[1]!.blocks.length, 1);
});

test("G3.4 preserveInterruptedTurn keeps valid partial text and removes only empty placeholders", () => {
  const partial = makeMsg({ id: "local-assistant-1", body: "وصل هذا الجزء قبل الانقطاع" });
  const kept = preserveInterruptedTurn([partial], "local-assistant-1");
  assert.equal(kept.preservedPartial, true);
  assert.equal(kept.messages.length, 1);
  assert.equal(kept.messages[0]!.turnStatus, "uncertain");
  assert.equal(kept.messages[0]!.body, "وصل هذا الجزء قبل الانقطاع");

  const empty = makeMsg({ id: "local-assistant-2", body: "   " });
  const dropped = preserveInterruptedTurn([empty], "local-assistant-2");
  assert.equal(dropped.preservedPartial, false);
  assert.equal(dropped.messages.length, 0);
});

test("G3.5 deriveStreamUxState & StreamStatusBanner cover all G3-05 states in RTL and LTR", () => {
  assert.equal(
    deriveStreamUxState({ streaming: true, stage: "understanding", hasPartialBody: false, hasPendingVerification: false, hasInterruptedPartial: false, hasError: false, canRetry: false }),
    "INITIAL_LOADING",
  );
  assert.equal(
    deriveStreamUxState({ streaming: true, stage: null, hasPartialBody: true, hasPendingVerification: false, hasInterruptedPartial: false, hasError: false, canRetry: false }),
    "ACTIVE_STREAMING",
  );
  assert.equal(
    deriveStreamUxState({ streaming: true, stage: "searching", hasPartialBody: false, hasPendingVerification: false, hasInterruptedPartial: false, hasError: false, canRetry: false }),
    "WAITING_FOR_CARDS",
  );
  assert.equal(
    deriveStreamUxState({ streaming: false, stage: null, hasPartialBody: false, hasPendingVerification: true, hasInterruptedPartial: false, hasError: false, canRetry: false }),
    "RECOVERABLE_ERROR",
  );
  assert.equal(
    deriveStreamUxState({ streaming: false, stage: null, hasPartialBody: false, hasPendingVerification: false, hasInterruptedPartial: true, hasError: false, canRetry: true }),
    "INTERRUPTED",
  );
  assert.equal(
    deriveStreamUxState({ streaming: false, stage: null, hasPartialBody: false, hasPendingVerification: false, hasInterruptedPartial: false, hasError: false, canRetry: false }),
    "IDLE",
  );

  // IDLE renders nothing (no permanent spinner)
  assert.equal(render(<StreamStatusBanner phase="IDLE" />), "");

  for (const phase of ["INITIAL_LOADING", "ACTIVE_STREAMING", "WAITING_FOR_CARDS", "CARD_HYDRATING", "COMPLETED", "INTERRUPTED", "RECOVERABLE_ERROR", "NON_RECOVERABLE_ERROR"] as StreamUxPhase[]) {
    const rtl = render(<StreamStatusBanner phase={phase} dir="rtl" onRetry={() => {}} />);
    const ltr = render(<StreamStatusBanner phase={phase} dir="ltr" onRetry={() => {}} />);
    assert.ok(rtl.includes(`data-stream-phase="${phase}"`), `missing RTL phase ${phase}`);
    assert.ok(ltr.includes(`data-stream-phase="${phase}"`), `missing LTR phase ${phase}`);
  }
});

test("G3.6 segmentBidiText & RichText isolate mixed Latin/numeric runs while preserving Arabic dialect text", () => {
  const dialectMixed = "شلونك! سعر iPhone 16 Pro عندنا 349.500 KWD وبرمز ORD-2026-99 جاهز للتوصيل.";
  const segments = segmentBidiText(dialectMixed);
  const isolated = segments.filter((s) => s.isolateLtr).map((s) => s.text);
  assert.ok(isolated.some((t) => t.includes("iPhone 16 Pro")));
  assert.ok(isolated.some((t) => t.includes("349.500 KWD")));
  assert.ok(isolated.some((t) => t.includes("ORD-2026-99")));

  const html = render(<RichText body={dialectMixed} />);
  assert.ok(html.includes('dir="rtl"'));
  assert.ok(html.includes('<bdi dir="ltr">iPhone 16 Pro</bdi>'));
  assert.ok(html.includes('<bdi dir="ltr">349.500 KWD</bdi>'));
  assert.ok(html.includes("شلونك!"));
});

test("an earlier price offer takes its state from the server's re-read, and nothing else moves", () => {
  const offer = (status: string): AiUiBlock[] =>
    [{ type: "SURFACE", payload: { surface: "NEGOTIATION_REVIEW", negotiation: { view: "REVIEW", status } } }] as unknown as AiUiBlock[];
  const local = [makeMsg({ id: "a", blocks: offer("PENDING") }), makeMsg({ id: "b", body: "نص على الشاشة" }), makeMsg({ id: "c", blocks: offer("PENDING") })];
  const read = withOfferStates(local, [makeMsg({ id: "a", blocks: offer("CANCELLED") }), makeMsg({ id: "b", body: "نص آخر" })]);
  assert.equal(((read[0]!.blocks[0] as any).payload.negotiation as { status: string }).status, "CANCELLED");
  assert.equal(read[1], local[1]);
  assert.equal(read[2], local[2]);
  assert.equal(withOfferStates(local, [makeMsg({ id: "a", blocks: offer("PENDING") })]), local);
  assert.equal(withOfferStates(local, undefined), local);
  // The receipt under the card is the same step: read again with it.
  const receipt = (lifecycle: string) => [{ action: "SEND_NEGOTIATION_OFFER", lifecycle, title: lifecycle }] as never;
  const waiting = [makeMsg({ id: "a", receipts: receipt("REQUIRES_CONFIRMATION") })];
  assert.equal(withOfferStates(waiting, [makeMsg({ id: "a", receipts: receipt("SUCCEEDED") })])[0]!.receipts![0]!.lifecycle, "SUCCEEDED");
});
