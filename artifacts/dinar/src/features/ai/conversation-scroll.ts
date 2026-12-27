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
