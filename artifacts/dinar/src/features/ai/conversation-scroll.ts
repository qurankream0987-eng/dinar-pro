/**
 * G-UX-01 — Deterministic Conversation Scroll-Anchor Controller.
 *
 * Solves reading-position jumps during active streaming:
 * - If the user scrolls upward by > UPWARD_DRIFT_PX — EVEN WHILE `scrollHeight`
 *   is growing from incoming stream chunks — auto-follow pauses immediately so
 *   the reader is never snapped back to the bottom while inspecting earlier messages or cards.
 * - Auto-follow resumes only when the user scrolls back within `thresholdPx` of
 *   the bottom or explicitly clicks "Jump to latest".
 * - Nothing but the reader moving up ends it: a touch or a focus while a large piece of
 *   text arrives leaves the end out of view for a moment, and is not a wish to stay behind.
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

  // A thread that got shorter also moves up, but it lands on its very end.
  const atEnd = distanceFromBottom(current) < 1;
  const cameDown = !previous || current.top > previous.top || atEnd;

  let autoFollow = wasAutoFollowing;
  if (movedUpward && !atEnd && (userScrolledRecently || !pinnedToBottom)) {
    autoFollow = false;
  } else if (!wasAutoFollowing) {
    autoFollow = pinnedToBottom && cameDown;
  }

  return {
    autoFollow,
    pinnedToBottom,
    showJumpToLatest: !autoFollow && !pinnedToBottom,
  };
}

/** How quickly the thread catches up with the text: most of a new line's height within a quarter second. */
const FOLLOW_EASE_MS = 90;

/**
 * Keeps the end of the thread in view while the text is written. The thread glides down with the words
 * instead of jumping a line at a time; a reader who moves up by hand stops it at once.
 */
export function createConversationFollower(onReaderUp: () => void) {
  let frame = 0;
  let last = 0;
  let placed = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    frame = 0;
  };
  const tick = (viewport: HTMLElement, now: number) => {
    frame = 0;
    const end = viewport.scrollHeight - viewport.clientHeight;
    const top = viewport.scrollTop;
    // Above where it was left, and not because the thread got shorter: the reader's own hand.
    if (top < Math.min(placed, end) - 2) return onReaderUp();
    const gap = end - top;
    if (gap < 1) return;
    viewport.scrollTop = top + Math.max(1, gap * (1 - Math.exp(-(now - last) / FOLLOW_EASE_MS)));
    placed = viewport.scrollTop;
    last = now;
    frame = requestAnimationFrame((at) => tick(viewport, at));
  };
  return {
    stop,
    follow(viewport: HTMLElement, glide: boolean) {
      const gap = distanceFromBottom({ top: viewport.scrollTop, height: viewport.scrollHeight, client: viewport.clientHeight });
      // Opening a thread, or a reader who wants no motion: the end at once.
      if (!glide || gap > viewport.clientHeight * 1.5 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        stop();
        viewport.scrollTop = viewport.scrollHeight;
        return;
      }
      if (frame) return;
      placed = viewport.scrollTop;
      last = performance.now();
      frame = requestAnimationFrame((at) => tick(viewport, at));
    },
  };
}
