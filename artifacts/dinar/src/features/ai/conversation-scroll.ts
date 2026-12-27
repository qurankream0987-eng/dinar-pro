/**
 * G-UX-01 — Deterministic Conversation Scroll-Anchor Controller.
 *
 * Solves reading-position jumps during active streaming:
 * - If the user scrolls upward by > UPWARD_DRIFT_PX — EVEN WHILE `scrollHeight`
 *   is growing from incoming stream chunks — auto-follow pauses immediately so
 *   the reader is never snapped back to the bottom while inspecting earlier messages or cards.
 * - Auto-follow resumes only when the user scrolls back within `thresholdPx` of
 *   the bottom or explicitly clicks "Jump to latest".
 */

export interface ScrollGeometry {
  top: number;
  height: number;
  client: number;
}

export interface ScrollDecision {
  autoFollow: boolean;
  pinnedToBottom: boolean;
  showJumpToLatest: boolean;
}

export const DEFAULT_PIN_THRESHOLD_PX = 96;
export const UPWARD_INTENT_PX = 4;

export function distanceFromBottom(geometry: ScrollGeometry): number {
  return Math.max(0, geometry.height - geometry.client - geometry.top);
}

export function isPinnedToBottom(
  geometry: ScrollGeometry,
  thresholdPx = DEFAULT_PIN_THRESHOLD_PX,
): boolean {
  return distanceFromBottom(geometry) < thresholdPx;
}

export function evaluateConversationScroll(input: {
  previous: ScrollGeometry | null;
  current: ScrollGeometry;
  wasAutoFollowing: boolean;
  userScrolledRecently: boolean;
  thresholdPx?: number;
}): ScrollDecision {
  const { previous, current, wasAutoFollowing, userScrolledRecently } = input;
  const threshold = input.thresholdPx ?? DEFAULT_PIN_THRESHOLD_PX;
  const pinnedToBottom = isPinnedToBottom(current, threshold);

  // Moving upward by more than UPWARD_INTENT_PX always signals reader intent to inspect
  // earlier messages/cards — even if the thread grew simultaneously from streaming deltas.
  const movedUpward = Boolean(previous && current.top < previous.top - UPWARD_INTENT_PX);

  let autoFollow = wasAutoFollowing;
  if (movedUpward && !pinnedToBottom) {
    autoFollow = false;
  } else if (userScrolledRecently || !wasAutoFollowing) {
    autoFollow = pinnedToBottom;
  }

  return {
    autoFollow,
    pinnedToBottom,
    showJumpToLatest: !autoFollow && !pinnedToBottom,
  };
}

/**
 * How far a new answer may pull the thread. "answer": down to its first line and no further, so a long
 * answer is read from its start; "end": to the last line, for a reader who went there or opened a thread.
 */
export type FollowMode = "answer" | "end";
const ANSWER_MARGIN_PX = 20;

/** Where the answer to the last question starts, in scroll coordinates; undefined before it exists. */
function answerStart(viewport: HTMLElement): number | undefined {
  const turns = [...viewport.querySelectorAll<HTMLElement>('[data-testid^="message-user-"], [data-testid^="message-assistant-"]')];
  const asked = turns.findLastIndex((turn) => turn.dataset.testid?.startsWith("message-user-"));
  const answer = asked < 0 ? undefined : turns[asked + 1];
  if (!answer) return undefined;
  return Math.max(0, viewport.scrollTop + answer.getBoundingClientRect().top - viewport.getBoundingClientRect().top - ANSWER_MARGIN_PX);
}

export function followConversation(viewport: HTMLElement, mode: FollowMode): void {
  const end = viewport.scrollHeight - viewport.clientHeight;
  const start = mode === "answer" ? answerStart(viewport) : undefined;
  viewport.scrollTop = start === undefined ? end : Math.min(end, start);
}

/** The reader moved below the answer's first line by hand: from there the end is what they follow. */
export function readerPassedAnswerStart(viewport: HTMLElement): boolean {
  const start = answerStart(viewport);
  return start !== undefined && viewport.scrollTop > start + 8;
}
