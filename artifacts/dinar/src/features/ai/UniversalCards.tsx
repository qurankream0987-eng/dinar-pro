import type { MouseEvent } from "react";
import { UniversalCardsPayloadSchema } from "@workspace/api-zod/connect";
import { universalCardSurface } from "./universal-card-surface";
import { ComposedSurfaceView } from "./surface/ComposedSurface";
import { StoreBaskets } from "./StoreBasket";

/** A tap anywhere on an unverified store's product does what its own button does: opens its page on the store's site. */
function openStorePage(event: MouseEvent<HTMLDivElement>) {
  const target = event.target as HTMLElement;
  // React also bubbles taps from the button's own dialog, which is drawn elsewhere in the page.
  if (!event.currentTarget.contains(target) || target.closest("button, a, input, label, [role=dialog]") || window.getSelection()?.toString()) return;
  event.currentTarget.querySelector<HTMLButtonElement>('button[data-testid^="connect-external-"]')?.click();
}

export function UniversalCards({ payload, resultSetId, publicBasket = false, pick = false, storeCard = false, active = true, onSend }: { payload: unknown; resultSetId: string; publicBasket?: boolean; pick?: boolean; storeCard?: boolean; active?: boolean; onSend?: (text: string) => void }) {
  const parsed = UniversalCardsPayloadSchema.safeParse(payload);
  if (!parsed.success) return <p role="status">تعذر التحقق من بيانات البطاقات؛ أعد البحث.</p>;
  return <section aria-label="نتائج المزوّدين الخارجيين" className="mt-3 min-w-0 max-w-full" data-testid="connect-results">
    <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">{parsed.data.cards.map((card, index) => <div key={card.id} className="min-w-0" onClick={card.providerId?.startsWith("public:") ? openStorePage : undefined} data-opens-store={card.providerId?.startsWith("public:") || undefined}><ComposedSurfaceView surface={universalCardSurface(card, resultSetId, pick && onSend ? index + 1 : undefined, storeCard && onSend ? index + 1 : undefined)} active={active} onSend={onSend} /></div>)}</div>
    {publicBasket && <StoreBaskets cards={parsed.data.cards} resultSetId={resultSetId} />}
    <p className="mt-3 text-sm text-muted-foreground">{parsed.data.note}</p>
    {parsed.data.comparisonNote && <p className="mt-2 text-sm text-muted-foreground">{parsed.data.comparisonNote}</p>}
  </section>;
}
