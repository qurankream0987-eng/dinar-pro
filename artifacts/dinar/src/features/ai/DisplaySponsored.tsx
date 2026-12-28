import { useEffect, useRef, useState } from "react";
import { useAccount } from "@/account/Account";
import { commerceV2Ui } from "@/lib/commerce-mode";
import { Link } from "wouter";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { SmartImage } from "@/ui/Media";

/**
 * Jassim Ads Phase 1 display placements: the welcome hero carousel (paid VIP campaigns) and the
 * desktop sidebar card. The server decides everything (eligibility, order, label) and returns
 * nothing while DINAR_JASSIM_ADS is off — then this renders nothing at all. Every card shows the
 * sponsored label; it is never presented as Jassim's own answer. Visual polish: Google UI-15.
 */
type Card = { slot: number; kind?: "LISTING" | "STORE"; promotionId?: string; businessId?: string; connectOfferId?: string; listingId: string; title: string; price: string | null; currency: string; city: string | null; imagePath: string | null; sellerName: string; label: string; path: string; offer?: SponsoredOffer };
/** PR-A7: the listing's own wholesale price or running discount, as the server read it now. */
type SponsoredOffer = { kind: "WHOLESALE" | "DISCOUNT"; label: string };
function OfferLine({ offer, className = "" }: { offer?: SponsoredOffer; className?: string }) {
  return offer ? <span className={`block text-xs font-semibold text-emerald-700 ${className}`} data-testid="sponsored-offer">{offer.label}</span> : null;
}

type Slot = "HERO" | "SIDEBAR" | "TOP_BAR" | "STORE_BOOST" | "FEATURED_STORE" | "CATEGORY_SPONSORSHIP" | "SEASONAL";

/** What the viewer has on screen: the ads never repeat it, and the strip follows its words. */
export type OnScreen = { key: string; search?: string; listingIds: string[] };
/** Products already shown by another ad space, so one product is never advertised twice on a screen. */
const advertised = new Map<Slot, string[]>();

/** Counts changes from one market to another; the first market known is not a change (the ads are asked for once). */
function useMarketChanges() {
  const id = useAccount().market?.id;
  const last = useRef(id);
  const changes = useRef(0);
  if (id && id !== last.current) {
    if (last.current) changes.current++;
    last.current = id;
  }
  return changes.current;
}

function usePlacement(slot: Slot, conversationId?: string, refreshKey?: string, onScreen?: OnScreen) {
  const [settledFor, setSettledFor] = useState<string>();
  const [cards, setCards] = useState<Card[]>([]);
  const [context, setContext] = useState<"CONVERSATION" | "MARKET">("MARKET");
  const marketChanges = useMarketChanges();
  // The ad of the market just left goes at once, not when the next answer arrives.
  useEffect(() => { if (marketChanges) setCards([]); }, [marketChanges]);
  useEffect(() => {
    let alive = true;
    // The sidebar follows the open conversation: the server reads its context (owner-checked).
    const params = new URLSearchParams({ slot, ...(conversationId ? { conversationId } : {}), ...(onScreen?.search ? { q: onScreen.search.slice(0, 200) } : {}), ...(onScreen?.listingIds.length ? { results: "1" } : {}) });
    const elsewhere = [...advertised].flatMap(([other, ids]) => (other === slot ? [] : ids));
    const shown = [...new Set([...(onScreen?.listingIds ?? []), ...elsewhere])].slice(0, 48);
    if (shown.length) params.set("shown", shown.join(",").slice(0, 2400));
    fetch(`/api/ads/placements?${params}`, { credentials: "include" })
      .then((response) => (response.ok ? response.json() : { cards: [] }))
      .then((data: { cards?: Card[]; context?: "CONVERSATION" | "MARKET" }) => {
        if (!alive) return;
        const cards = Array.isArray(data.cards) ? data.cards : [];
        advertised.set(slot, cards.map((card) => card.listingId));
        setCards(cards);
        setSettledFor(onScreen?.key ?? "");
        setContext(data.context === "CONVERSATION" ? "CONVERSATION" : "MARKET");
      })
      .catch(() => { if (alive) { setCards([]); setSettledFor(onScreen?.key ?? ""); } });
    return () => {
      alive = false;
      advertised.delete(slot);
    };
    // onScreen is read through its key: the same results are asked about once.
  }, [slot, conversationId, refreshKey, onScreen?.key, marketChanges]);
  // Until the answer for this search arrives, an ad chosen before it is not shown beside it.
  const settled = settledFor === (onScreen?.key ?? "");
  return { cards: settled || !onScreen ? cards : [], context, settled };
}

/** A click on a paid card is recorded by the server (never who clicked, only a keyed count). */
function recordClick(slot: Slot, card: Card) {
  if (!card.promotionId) return;
  void fetch("/api/ads/placements/engagement", { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ slot, promotionId: card.promotionId, kind: card.kind ?? "LISTING" }), keepalive: true }).catch(() => undefined);
}

/** Commerce v2: at most 3 slides; a touch pauses rotation, which resumes after 10 s without touch. */
export const MAX_CAROUSEL_SLIDES = 3;
export const TOUCH_RESUME_MS = 10_000;
function useTouchPause(setPaused: (paused: boolean) => void) {
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  if (!commerceV2Ui) return {};
  return {
    onPointerDown: (event: { pointerType: string }) => {
      if (event.pointerType === "mouse") return;
      setPaused(true);
      window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => setPaused(false), TOUCH_RESUME_MS);
    },
  };
}
const slides = <T,>(cards: T[]) => (commerceV2Ui ? cards.slice(0, MAX_CAROUSEL_SLIDES) : cards);

const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * The main ad sits above the first message. It is asked for (and so counted as shown) only once its
 * place is on the screen: opening a long conversation at its end counts no view for the seller.
 */
export function HeroSponsored({ onScreen, onEmpty }: { onScreen?: OnScreen; onEmpty?: () => void } = {}) {
  const place = useRef<HTMLDivElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !place.current) return;
    if (typeof IntersectionObserver === "undefined") return setSeen(true);
    const watch = new IntersectionObserver((entries) => entries.some((entry) => entry.isIntersecting) && setSeen(true));
    watch.observe(place.current);
    return () => watch.disconnect();
  }, [seen]);
  return seen ? <HeroCarousel onScreen={onScreen} onEmpty={onEmpty} /> : <div ref={place} className="h-px" aria-hidden />;
}

/**
 * A conversation has room for one paid space: the main ad or the strip, by turns between conversations.
 * When the one whose turn it is has nothing, the other is asked instead. A wide screen adds the sidebar's.
 */
export function useAdTurn(conversationId?: string, resultsKey = "") {
  const [visitor] = useState(() => Math.floor(Math.random() * 2));
  const [emptyFor, setEmptyFor] = useState<Record<string, string>>({});
  const key = `${conversationId ?? "guest"}:${resultsKey}`;
  const first = (conversationId ? conversationId.charCodeAt(conversationId.length - 1) : visitor) % 2 ? "HERO" : "STRIP";
  const empty = emptyFor.key === key ? emptyFor.space : undefined;
  const turn = empty === first ? (first === "HERO" ? "STRIP" : "HERO") : first;
  return {
    hero: turn === "HERO",
    strip: turn === "STRIP",
    onEmpty: (space: "HERO" | "STRIP") => { if (space === first) setEmptyFor({ key, space }); },
  };
}

function HeroCarousel({ onScreen, onEmpty }: { onScreen?: OnScreen; onEmpty?: () => void }) {
  // Results on screen: the main ad is about them, or the space is empty.
  const placement = usePlacement("HERO", undefined, undefined, onScreen);
  useEmpty(placement.settled && !placement.cards.length, () => onEmpty?.());
  // A product that is in the results already leaves the main space at once.
  const cards = slides(placement.cards.filter((card) => !onScreen?.listingIds.includes(card.listingId)));
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const touch = useTouchPause(setPaused);
  useEffect(() => {
    if (cards.length < 2 || paused || reducedMotion()) return;
    const timer = window.setInterval(() => setIndex((value) => (value + 1) % cards.length), 6000);
    return () => window.clearInterval(timer);
  }, [cards.length, paused]);
  if (!cards.length) return null;
  const card = cards[index % cards.length]!;
  const go = (step: number) => setIndex((value) => (value + step + cards.length) % cards.length);
  return (
    <section
      className={`relative mx-auto mb-4 w-full max-w-3xl overflow-hidden rounded-2xl border border-amber-300/60 shadow-sm ${commerceV2Ui ? "glass-card" : "bg-card"}`}
      {...touch}
      aria-roledescription="carousel"
      aria-label="عروض ممولة"
      data-testid="hero-sponsored"
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={() => setPaused(false)}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") go(1);
        if (event.key === "ArrowRight") go(-1);
      }}
    >
      <Link href={card.path} className="flex min-h-32 items-center gap-4 p-4" data-testid="hero-sponsored-card" data-kind={card.kind ?? "LISTING"} data-listing-id={card.listingId} onClick={() => recordClick("HERO", card)}>
        <span className="h-28 w-28 shrink-0 overflow-hidden rounded-xl bg-muted sm:h-36 sm:w-36" data-testid="hero-sponsored-image">
          {card.imagePath ? <SmartImage src={card.imagePath} alt="" /> : null}
        </span>
        <span className="min-w-0 flex-1 space-y-1">
          <span className="inline-block rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900" data-testid="hero-sponsored-label">{card.label}</span>
          <strong className="block truncate text-base">{card.title}</strong>
          <span className="block text-sm text-muted-foreground">
            {card.kind === "STORE" ? "متجر على جاسم — تصفّح منتجاته" : card.price ? <span dir="ltr" className="num font-semibold text-foreground">{card.price} {card.currency}</span> : "السعر بالاتفاق"}
            {card.city ? ` · ${card.city}` : ""}
          </span>
          {card.kind !== "STORE" ? <OfferLine offer={card.offer} /> : null}
          <span className="mt-1 inline-flex h-8 items-center rounded-full bg-amber-400 px-3 text-xs font-semibold text-amber-950">{card.kind === "STORE" ? "زيارة المتجر" : "عرض التفاصيل والشراء"}</span>
        </span>
      </Link>
      {cards.length > 1 && (
        <div className="flex items-center justify-center gap-2 pb-3">
          <button type="button" className="grid h-9 w-9 place-items-center rounded-full border" aria-label="العرض السابق" onClick={() => go(-1)}><ChevronRight size={16} aria-hidden /></button>
          {cards.map((item, i) => (
            <span key={item.listingId} className={`h-2 w-2 rounded-full ${i === index % cards.length ? "bg-amber-500" : "bg-muted-foreground/30"}`} aria-hidden />
          ))}
          <button type="button" className="grid h-9 w-9 place-items-center rounded-full border" aria-label="العرض التالي" onClick={() => go(1)}><ChevronLeft size={16} aria-hidden /></button>
        </div>
      )}
    </section>
  );
}

type SidebarProps = {
  conversationId?: string;
  refreshKey?: string;
  onScreen?: OnScreen;
  /** The wide layout's sidebar is folded away. */
  collapsed?: boolean;
  /** Opens the product inside the conversation; a store keeps its own page. */
  onOpenListing?: (listingId: string, label: string) => void;
};

/**
 * Sidebar ad space (owner design, 2026-12-27): one fixed card above the account with the product photo,
 * the price and the city, rotating through up to three ranked ads (dots). The server ranks; the first
 * card is always the most relevant one. With an open conversation it shows only ads related to it.
 */
export function SidebarSponsored({ collapsed, ...props }: SidebarProps = {}) {
  // Asked for (and so counted as shown) only while the sidebar is on the screen: the phone's drawer
  // mounts it when opened, and the wide sidebar can be folded.
  const [wide, setWide] = useState(() => typeof window !== "undefined" && window.matchMedia(WIDE).matches);
  useEffect(() => {
    const screen = window.matchMedia(WIDE);
    const changed = () => setWide(screen.matches);
    screen.addEventListener("change", changed);
    return () => screen.removeEventListener("change", changed);
  }, []);
  return wide && collapsed ? null : <SidebarCarousel {...props} />;
}
const WIDE = "(min-width: 1024px)";

function SidebarCarousel({ conversationId, refreshKey, onScreen, onOpenListing }: SidebarProps) {
  const placement = usePlacement("SIDEBAR", conversationId, refreshKey, onScreen);
  const { context } = placement;
  const cards = slides(placement.cards);
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const touch = useTouchPause(setPaused);
  useEffect(() => setIndex(0), [cards]);
  useEffect(() => {
    if (cards.length < 2 || paused || reducedMotion()) return;
    const timer = window.setInterval(() => setIndex((value) => (value + 1) % cards.length), 7000);
    return () => window.clearInterval(timer);
  }, [cards.length, paused]);
  if (!cards.length) return null;
  const card = cards[index % cards.length]!;
  return (
    <aside className={`mt-2 shrink-0 rounded-2xl border border-amber-300/60 p-2.5 ${commerceV2Ui ? "glass-card" : "bg-card"}`} aria-label="إعلان ممول" aria-roledescription="carousel" data-testid="sidebar-sponsored" data-count={cards.length} data-context={context} {...touch}
      onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} onFocus={() => setPaused(true)} onBlur={() => setPaused(false)}>
      <Link href={card.path} className="flex items-center gap-3" data-testid="sidebar-sponsored-card" data-kind={card.kind ?? "LISTING"} data-listing-id={card.listingId} data-slot={card.slot} onClick={(event) => {
        recordClick("SIDEBAR", card);
        if (card.kind === "STORE" || !onOpenListing || event.ctrlKey || event.metaKey || event.shiftKey) return;
        event.preventDefault();
        onOpenListing(card.listingId, card.label);
      }}>
        <span className="h-16 w-16 shrink-0 overflow-hidden rounded-xl bg-muted" data-testid="sidebar-sponsored-image">{card.imagePath ? <SmartImage src={card.imagePath} alt="" /> : null}</span>
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="inline-block rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-900">{card.label}</span>
          <strong className="block truncate text-sm">{card.title}</strong>
          <span className="block truncate text-xs text-muted-foreground">
            {card.kind === "STORE" ? "متجر على جاسم" : card.price ? <span dir="ltr" className="num font-semibold text-amber-700">{card.price} {card.currency}</span> : "السعر بالاتفاق"}
            {card.city ? ` · ${card.city}` : ""}
          </span>
          {card.kind !== "STORE" ? <OfferLine offer={card.offer} className="truncate" /> : null}
        </span>
      </Link>
      {cards.length > 1 && (
        <div className="-mb-2.5 flex items-center justify-center" data-testid="sidebar-sponsored-dots">
          {cards.map((item, i) => (
            <button key={`${item.kind}-${item.listingId}`} type="button" className="grid w-6 place-items-center" aria-label={`الإعلان ${i + 1} من ${cards.length}`} aria-current={i === index % cards.length} onClick={() => setIndex(i)}>
              <span aria-hidden className={`h-2 w-2 rounded-full ${i === index % cards.length ? "bg-amber-500" : "bg-muted-foreground/30"}`} />
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}

/**
 * P5 (Batch 1): the strip above an open conversation (TOP_BAR). One server-chosen card or nothing at
 * all — never an empty slot. It sits outside the scrolling thread, so it never covers a message or
 * the composer, and it is not shown on the welcome screen (the hero is there).
 */
/**
 * The shared sponsored shelf (owner decision 2026-12-13): ONE surface inside the conversation with
 * four shapes. The server decides everything — which campaigns are eligible, the order, the count
 * and the label; this component only picks a layout from the placement. It renders nothing at all
 * when a placement has no eligible campaign, so an empty slot never shows filler.
 */
const SHELF_SLOTS = ["FEATURED_STORE", "STORE_BOOST", "CATEGORY_SPONSORSHIP", "SEASONAL"] as const;
type ShelfSlot = (typeof SHELF_SLOTS)[number];

const SHELF_HEADINGS: Record<ShelfSlot, string> = {
  FEATURED_STORE: "متجر مميز",
  STORE_BOOST: "متاجر في سوقك",
  CATEGORY_SPONSORSHIP: "رعاية فئة",
  SEASONAL: "موسم",
};

type StripProps = { conversationId?: string; onScreen?: OnScreen; onEmpty: () => void };
/** Tells the strip that this space has nothing, so the next one is asked (and only then counted). */
function useEmpty(empty: boolean, onEmpty: () => void) {
  useEffect(() => { if (empty) onEmpty(); }, [empty]);
}

function ShelfBlock({ placement, conversationId, onScreen, onEmpty }: StripProps & { placement: ShelfSlot }) {
  const { cards, settled } = usePlacement(placement, conversationId, undefined, onScreen);
  useEmpty(settled && !cards.length, onEmpty);
  if (!cards.length) return null;
  const hero = placement === "FEATURED_STORE";
  const banner = placement === "SEASONAL";
  const header = placement === "CATEGORY_SPONSORSHIP";
  return (
    <section
      className="ai-shelf"
      aria-label={`${SHELF_HEADINGS[placement]} — إعلان ممول`}
      data-testid="conversation-ad-shelf"
      data-placement={placement}
      data-shape={hero ? "STORE_HERO" : banner ? "SEASONAL_BANNER" : header ? "CATEGORY_HEADER" : "STORE_CARD"}
    >
      <p className="ai-shelf__heading">{SHELF_HEADINGS[placement]}</p>
      <div className={hero || banner ? "ai-shelf__row ai-shelf__row--wide" : "ai-shelf__row"}>
        {cards.map((card) => (
          <Link
            key={`${card.kind ?? "LISTING"}-${card.promotionId ?? card.listingId}`}
            href={card.path}
            className={hero ? "ai-shelf__card ai-shelf__card--hero" : banner ? "ai-shelf__card ai-shelf__card--banner" : "ai-shelf__card"}
            data-testid="conversation-ad-shelf-card"
            data-kind={card.kind ?? "LISTING"}
            data-listing-id={card.listingId}
            onClick={() => recordClick(placement, card)}
          >
            <span className="ai-shelf__image" aria-hidden>{card.imagePath ? <SmartImage src={card.imagePath} alt="" /> : null}</span>
            <span className="ai-shelf__body">
              <span className="ai-top-bar-ad__label">{card.label}</span>
              <strong className="ai-shelf__title">{card.title}</strong>
              {card.connectOfferId ? (
                <span className="ai-shelf__meta" data-testid="conversation-ad-shelf-connect">
                  {card.price ? <span dir="ltr" className="num">{card.price} {card.currency}</span> : null} · {card.sellerName}
                </span>
              ) : card.kind === "STORE" ? (
                <span className="ai-shelf__meta">متجر على جاسم</span>
              ) : card.price ? (
                <span dir="ltr" className="num ai-shelf__meta">{card.price} {card.currency}</span>
              ) : null}
              {card.kind !== "STORE" ? <OfferLine offer={card.offer} className="ai-shelf__meta" /> : null}
            </span>
          </Link>
        ))}
      </div>
    </section>
  );
}

const STRIP_SLOTS = ["TOP_BAR", ...SHELF_SLOTS] as const;

/**
 * One paid strip above the conversation, never a stack of them. Its turn starts at a different space
 * for each conversation, so every space that was sold is seen; an empty one passes to the next.
 * Results that already carry a labelled ad need no strip above them.
 */
export function SponsoredStrip({ conversationId, onScreen, resultsHaveAd, onNone }: { conversationId?: string; onScreen?: OnScreen; resultsHaveAd?: boolean; onNone?: () => void }) {
  return resultsHaveAd ? null : <StripTurn key={onScreen?.key ?? ""} conversationId={conversationId} onScreen={onScreen} onNone={onNone} />;
}

function StripTurn({ conversationId, onScreen, onNone }: { conversationId?: string; onScreen?: OnScreen; onNone?: () => void }) {
  const [start] = useState(() => (conversationId ? [...conversationId].reduce((sum, char) => sum + char.charCodeAt(0), 0) : Math.floor(Math.random() * STRIP_SLOTS.length)) % STRIP_SLOTS.length);
  const [passed, setPassed] = useState(0);
  useEmpty(passed >= STRIP_SLOTS.length, () => onNone?.());
  if (passed >= STRIP_SLOTS.length) return null;
  const slot = STRIP_SLOTS[(start + passed) % STRIP_SLOTS.length]!;
  const props = { conversationId, onScreen, onEmpty: () => setPassed((value) => value + 1) };
  return slot === "TOP_BAR" ? <TopBarSponsored key={slot} {...props} /> : <ShelfBlock key={slot} placement={slot} {...props} />;
}

function TopBarSponsored({ conversationId, onScreen, onEmpty }: StripProps) {
  const { cards, settled } = usePlacement("TOP_BAR", conversationId, undefined, onScreen);
  useEmpty(settled && !cards.length, onEmpty);
  const card = cards[0];
  if (!card) return null;
  return (
    <aside className="ai-top-bar-ad" aria-label="إعلان ممول" data-testid="top-bar-sponsored">
      <Link href={card.path} className="ai-top-bar-ad__link" data-testid="top-bar-sponsored-card" data-kind={card.kind ?? "LISTING"} data-listing-id={card.listingId} onClick={() => recordClick("TOP_BAR", card)}>
        <span className="ai-top-bar-ad__image" aria-hidden>{card.imagePath ? <SmartImage src={card.imagePath} alt="" /> : null}</span>
        <span className="ai-top-bar-ad__label" data-testid="top-bar-sponsored-label">{card.label}</span>
        <strong className="ai-top-bar-ad__title">{card.title}</strong>
        {card.kind !== "STORE" && card.price ? <span dir="ltr" className="num ai-top-bar-ad__price">{card.price} {card.currency}</span> : null}
        {card.kind !== "STORE" ? <OfferLine offer={card.offer} className="ai-top-bar-ad__offer" /> : null}
      </Link>
    </aside>
  );
}
