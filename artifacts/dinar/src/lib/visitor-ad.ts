/**
 * The ads a visitor opened before signing in, so that an order placed right after can be traced to its ad.
 * Kept in this page's memory only: nothing is stored on the device, and a reload forgets it. The server
 * accepts one only when it recorded that click itself.
 */
type Clicked = { slot: string; promotionId: string; kind: "LISTING" | "STORE" };
let clicked: Clicked[] = [];

export const sendAdClick = (click: Clicked & { resumed?: true }) =>
  fetch("/api/ads/placements/engagement", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify(click), keepalive: true }).then(() => undefined, () => undefined);

export function rememberVisitorAd(click: Clicked) {
  clicked = [...clicked.filter((other) => other.promotionId !== click.promotionId), click].slice(-3);
}

/** Called once the visitor has an account session. */
export function resumeVisitorAds() {
  const pending = clicked;
  clicked = [];
  for (const click of pending) void sendAdClick({ ...click, resumed: true });
}
