import { useMemo, useState } from "react";
import { InlineCheckoutFrame } from "./surface/InlineCheckoutFrame";
import { ShoppingBag } from "lucide-react";
import type { UniversalCard } from "@workspace/api-zod/connect";
import { api } from "@/account/Account";
import { Button } from "@/ui/Button";
import { ReturnPrompt, useReturnPrompt } from "./surface/ReturnPrompt";

/**
 * Buy window basket (DINAR_CONNECT_BUY_WINDOW) for unverified stores: the buyer ticks products and
 * quantities here, then one «ادفع في موقع المتجر» tap. Where the store supports a ready cart link
 * (Shopify) it opens pre-filled on the store's own domain; otherwise each product opens to be added
 * there. The server re-checks every item and builds the destination; Jassim never sees the payment.
 */
type Plan =
  | { mode: "STORE_CART"; hostname: string; openPath: string; inlineCheckout?: boolean }
  | { mode: "ONE_BY_ONE"; hostname: string; items: { title: string; quantity: number; openPath: string }[] };

const OPEN_PATH = /^\/api\/connect\/outbound\/[0-9a-f-]{36}$/u;
const hostOf = (card: UniversalCard) => card.sourceLabel.split(" — ")[0]!.trim();

function OneStore({ cards, resultSetId }: { cards: UniversalCard[]; resultSetId: string }) {
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [list, setList] = useState<Extract<Plan, { mode: "ONE_BY_ONE" }>["items"] | null>(null);
  const [inline, setInline] = useState<string | null>(null);
  const returning = useReturnPrompt();
  const host = hostOf(cards[0]!);
  const chosen = Object.entries(quantities).filter(([, quantity]) => quantity > 0);
  const pay = async () => {
    if (busy || !chosen.length) return;
    setBusy(true);
    setError("");
    setList(null);
    setInline(null);
    const popup = window.open("about:blank", "_blank");
    if (popup) popup.opener = null;
    try {
      const plan = (await api("/connect/public-cart", "POST", { resultSetId, lines: chosen.map(([cardId, quantity]) => ({ cardId, quantity })) })) as Plan;
      if (plan.mode === "STORE_CART" && OPEN_PATH.test(plan.openPath) && plan.inlineCheckout === true) {
        popup?.close();
        setInline(plan.openPath);
      } else if (plan.mode === "STORE_CART" && OPEN_PATH.test(plan.openPath)) {
        if (popup) popup.location.replace(plan.openPath);
        else setList([{ title: `سلة ${host}`, quantity: chosen.length, openPath: plan.openPath }]);
      } else if (plan.mode === "ONE_BY_ONE" && plan.items.every((item) => OPEN_PATH.test(item.openPath))) {
        popup?.close();
        setList(plan.items);
      } else throw new Error("تعذر التحقق من وجهة الدفع.");
      returning.arm();
    } catch (caught) {
      popup?.close();
      setError(caught instanceof Error ? caught.message : "تعذر فتح سلة المتجر. أعد البحث.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-xl border border-border p-3 text-sm" data-testid="store-basket" data-host={host}>
      <p className="inline-flex items-center gap-1.5 font-semibold"><ShoppingBag size={14} aria-hidden /> سلتك من <span dir="ltr">{host}</span> <span className="text-xs font-normal text-muted-foreground">— غير موثّق</span></p>
      <ul className="mt-2 space-y-1">
        {cards.map((card) => (
          <li key={card.id} className="flex items-center justify-between gap-2">
            <span className="min-w-0 truncate">{card.title}</span>
            <select
              className="rounded-md border border-border bg-background px-1 py-0.5 text-xs"
              aria-label={`الكمية من ${card.title}`}
              value={quantities[card.id] ?? 0}
              onChange={(event) => setQuantities((current) => ({ ...current, [card.id]: Number(event.target.value) }))}
              data-testid="store-basket-qty"
            >
              {Array.from({ length: 11 }, (_, n) => <option key={n} value={n}>{n === 0 ? "—" : n.toLocaleString("ar-u-nu-latn")}</option>)}
            </select>
          </li>
        ))}
      </ul>
      <Button type="button" size="sm" className="mt-2 min-h-11" disabled={busy || !chosen.length} aria-busy={busy} onClick={() => void pay()} data-testid="store-basket-pay"
        aria-label={`ادفع في موقع ${host} — يفتح موقع المتجر في نافذة جديدة`}>
        {busy ? "نتحقق من السلة…" : `ادفع في موقع المتجر (${chosen.length.toLocaleString("ar-u-nu-latn")})`}
      </Button>
      <p className="mt-1 text-xs text-muted-foreground">الدفع على موقع المتجر نفسه؛ جاسم لا يستلم المال.</p>
      {list && (
        <div className="mt-2 text-xs" data-testid="store-basket-list">
          <p>{list.length > 1 || list[0]?.title !== `سلة ${host}` ? "هذا المتجر لا يدعم سلة جاهزة؛ افتح كل منتج وأضفه لسلته بالكمية المذكورة:" : "افتح سلة المتجر:"}</p>
          <ul className="mt-1 space-y-1">
            {list.map((item) => (
              <li key={item.openPath}>
                <a href={item.openPath} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer" className="underline">{item.title}</a> × {item.quantity.toLocaleString("ar-u-nu-latn")}
              </li>
            ))}
          </ul>
        </div>
      )}
      {inline && <InlineCheckoutFrame path={inline} label={`سلة ${host}`} onClose={() => setInline(null)} />}
      {error && <p role="alert" className="mt-2 text-xs text-destructive">{error}</p>}
      {returning.shown && <ReturnPrompt store={host} onReopen={() => { returning.dismiss(); void pay(); }} onDone={() => undefined} />}
    </div>
  );
}

export function StoreBaskets({ cards, resultSetId }: { cards: UniversalCard[]; resultSetId: string }) {
  const stores = useMemo(() => {
    const byStore = new Map<string, UniversalCard[]>();
    for (const card of cards) if (card.providerId?.startsWith("public:")) byStore.set(card.providerId, [...(byStore.get(card.providerId) ?? []), card]);
    return [...byStore.values()];
  }, [cards]);
  if (!stores.length) return null;
  return <div className="mt-3 space-y-3">{stores.map((group) => <OneStore key={group[0]!.providerId} cards={group} resultSetId={resultSetId} />)}</div>;
}
