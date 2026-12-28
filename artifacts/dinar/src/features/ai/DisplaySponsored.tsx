import { useEffect, useRef, useState, type MouseEvent } from "react";
import { useAccount } from "@/account/Account";
import { commerceV2Ui } from "@/lib/commerce-mode";
import { Link } from "wouter";
import { ChevronLeft, ChevronRight, Crown, MapPin, ShoppingCart, Store, Tag } from "lucide-react";
import { SmartImage } from "@/ui/Media";
import { rememberVisitorAd, sendAdClick } from "@/lib/visitor-ad";
import { reportAdSeen, useAdSeen } from "./ad-seen";
import "./DisplaySponsored.css";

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
  const click = { slot, promotionId: card.promotionId, kind: card.kind ?? "LISTING" } as const;
  void sendAdClick(click);
  rememberVisitorAd(click);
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

/** Which of the cards is shown: they take turns, and wait while a finger, a pointer or the keyboard is on them. */
function useRotation(count: number, every: number) {
  const [index, setIndex] = useState(0);
  const [paused, setPaused] = useState(false);
  const touch = useTouchPause(setPaused);
  useEffect(() => {
    if (count < 2 || paused || reducedMotion()) return;
    const timer = window.setInterval(() => setIndex((value) => (value + 1) % count), every);
    return () => window.clearInterval(timer);
  }, [count, paused, every, index]);
  const hold = { ...touch, onMouseEnter: () => setPaused(true), onMouseLeave: () => setPaused(false), onFocus: () => setPaused(true), onBlur: () => setPaused(false) };
  return { index: count ? index % count : 0, setIndex, go: (step: number) => setIndex((value) => (value + step + count) % count), hold };
}

type Opens = { /** Opens the product inside the conversation; a store keeps its own page. */ onOpenListing?: (listingId: string, label: string) => void };
/** A plain tap opens the product in the chat; a new tab or window stays the link's own. */
function openCard(slot: Slot, card: Card, event: MouseEvent, onOpenListing: Opens["onOpenListing"]) {
  recordClick(slot, card);
  if (card.kind === "STORE" || !onOpenListing || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  onOpenListing(card.listingId, card.label);
}

/** Counts the ad now in this place once it has been seen; the viewer is in the key, so another account counts anew. */
function useSeenCard(slot: Slot, card?: Card) {
  const viewer = useAccount().user?.id ?? "guest";
  return useAdSeen(card?.promotionId ? `${viewer}:${slot}:${card.promotionId}` : undefined, () => card && reportAdSeen(slot, card));
}

export type AdPlace = "PENDING" | "SHOWN" | "NONE";
/** Tells the page whether this space holds an ad, so that the screen never carries two. */
function useReport(settled: boolean, shown: boolean, onState?: (state: AdPlace) => void) {
  useEffect(() => { if (settled) onState?.(shown ? "SHOWN" : "NONE"); }, [settled, shown]);
}

/** Whether the window is at least this wide, followed while it changes size. */
function useWide(pixels: number) {
  const query = `(min-width: ${pixels}px)`;
  const [wide, setWide] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const screen = window.matchMedia(query);
    const changed = () => setWide(screen.matches);
    screen.addEventListener("change", changed);
    return () => screen.removeEventListener("change", changed);
  }, []);
  return wide;
}

/** How long one ad of the banner stays before the next takes its turn (owner, 2026-12-28). */
export const BANNER_TURN_MS = 30_000;
/**
 * The featured ads of the home screen (owner design, 2026-12-28), above the greeting: two panels side by side
 * on a computer, one on anything narrower. The server's ads are dealt out in order, first to the first panel,
 * so an ad belongs to one panel and is never in both; a single ad takes the whole width.
 */
export function HomeBanner({ onOpenListing, onState }: Opens & { onState?: (state: AdPlace) => void }) {
  const placement = usePlacement("HERO");
  const cards = placement.cards;
  // Below this width half a panel has no room for a price and a button beside the picture.
  const half = useWide(1280) && cards.length > 1;
  useReport(placement.settled, cards.length > 0, onState);
  if (!cards.length) return null;
  const panels = half ? [0, 1].map((side) => cards.filter((_, i) => i % 2 === side)) : [cards];
  return (
    <div className="ad-banners" data-testid="hero-sponsored">
      {panels.map((own, side) => <BannerPanel key={`${half}:${side}`} cards={own} half={half} onOpenListing={onOpenListing} />)}
    </div>
  );
}

/** One panel: its ads take turns by themselves, by the arrows, or by a swipe. Only what the server says of a product is written. */
function BannerPanel({ cards, half, onOpenListing }: Opens & { cards: Card[]; half: boolean }) {
  const { index, setIndex, go, hold } = useRotation(cards.length, BANNER_TURN_MS);
  const from = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  const card = cards[index];
  const seen = useSeenCard("HERO", card);
  if (!card) return null;
  const store = card.kind === "STORE";
  return (
    <section ref={seen} className={`ad-banner${half ? " is-half" : ""}`} {...hold} aria-roledescription="carousel" aria-label="إعلان ممول" data-testid="hero-sponsored-panel"
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") go(1);
        if (event.key === "ArrowRight") go(-1);
      }}
      onTouchStart={(event) => {
        swiped.current = false;
        from.current = event.touches.length === 1 ? { x: event.touches[0]!.clientX, y: event.touches[0]!.clientY } : null;
      }}
      onTouchEnd={(event) => {
        const start = from.current;
        const end = event.changedTouches[0];
        from.current = null;
        if (!start || !end || cards.length < 2) return;
        const across = end.clientX - start.x;
        if (Math.abs(across) < 40 || Math.abs(across) < Math.abs(end.clientY - start.y) * 1.5) return;
        swiped.current = true;
        // Only the click of this same touch is dropped; a later one (a mouse, a screen reader) opens the ad.
        window.setTimeout(() => { swiped.current = false; }, 400);
        // Right to left reading: the next ad waits on the left and is pulled in to the right.
        go(across > 0 ? 1 : -1);
      }}
      onClickCapture={(event) => {
        if (!swiped.current) return;
        swiped.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}>
      <Link href={card.path} className="ad-banner__card" data-testid="hero-sponsored-card" data-kind={card.kind ?? "LISTING"} data-listing-id={card.listingId} onClick={(event) => openCard("HERO", card, event, onOpenListing)}>
        <span className="ad-banner__image" data-testid="hero-sponsored-image">
          {/* All of them are loaded, so a turn never shows an empty frame. */}
          {cards.map((item, i) => item.imagePath ? <span key={item.listingId} hidden={i !== index}><SmartImage src={item.imagePath} alt="" eager /></span> : null)}
        </span>
        <span className="ad-banner__ribbon" aria-hidden><Crown size={16} />عرض مميز</span>
        <span key={card.listingId} className="ad-banner__body">
          <strong className="ad-banner__title">{card.title}</strong>
          <span className="ad-banner__facts">
            <span className="ad-banner__label" data-testid="hero-sponsored-label">{card.label}</span>
            {card.city ? <span><MapPin size={15} aria-hidden />{card.city}</span> : null}
            {store ? <span><Store size={15} aria-hidden />متجر على جاسم</span> : card.sellerName ? <span><Store size={15} aria-hidden />{card.sellerName}</span> : null}
            {!store && card.offer ? <span data-testid="sponsored-offer"><Tag size={15} aria-hidden />{card.offer.label}</span> : null}
          </span>
          <span className="ad-banner__actions">
            {store ? null : <span className="ad-banner__price">{card.price ? <bdi dir="ltr" className="num">{card.price} {card.currency}</bdi> : "السعر بالاتفاق"}</span>}
            <span className="ad-banner__cta"><ShoppingCart size={17} aria-hidden />{store ? "زيارة المتجر" : <span>عرض التفاصيل<span className="ad-banner__wide"> والشراء</span></span>}</span>
          </span>
        </span>
      </Link>
      {cards.length > 1 && (<>
        <button type="button" className="ad-banner__arrow is-back" aria-label="الإعلان السابق" onClick={() => go(-1)}><ChevronRight size={18} aria-hidden /></button>
        <button type="button" className="ad-banner__arrow is-next" aria-label="الإعلان التالي" onClick={() => go(1)}><ChevronLeft size={18} aria-hidden /></button>
        <div className="ad-banner__dots">
          {cards.map((item, i) => <button key={item.listingId} type="button" aria-label={`الإعلان ${i + 1} من ${cards.length}`} aria-current={i === index} onClick={() => setIndex(i)}><span aria-hidden /></button>)}
        </div>
      </>)}
    </section>
  );
}

type SidebarProps = Opens & {
  conversationId?: string;
  refreshKey?: string;
  onScreen?: OnScreen;
  /** The wide layout's sidebar is folded away. */
  collapsed?: boolean;
};

/**
 * Sidebar ad space (owner design, 2026-12-27): one fixed card above the account with the product photo,
 * the price and the city, rotating through up to three ranked ads (dots). The server ranks; the first
 * card is always the most relevant one. With an open conversation it shows only ads related to it.
 */
export function SidebarSponsored({ collapsed, ...props }: SidebarProps = {}) {
  // Asked for only while the sidebar is on the screen: the phone's drawer
  // mounts it when opened, and the wide sidebar can be folded.
  const wide = useWide(1024);
  return wide && collapsed ? null : <SidebarCarousel {...props} />;
}

function SidebarCarousel({ conversationId, refreshKey, onScreen, onOpenListing }: SidebarProps) {
  const placement = usePlacement("SIDEBAR", conversationId, refreshKey, onScreen);
  const { context } = placement;
  const cards = slides(placement.cards);
  const { index, setIndex, hold } = useRotation(cards.length, 7000);
  useEffect(() => setIndex(0), [placement.cards]);
  const seen = useSeenCard("SIDEBAR", cards[index]);
  if (!cards.length) return null;
  const card = cards[index]!;
  return (
    <aside ref={seen} className={`mt-2 shrink-0 rounded-2xl border border-amber-300/60 p-2.5 ${commerceV2Ui ? "glass-card" : "bg-card"}`} aria-label="إعلان ممول" aria-roledescription="carousel" data-testid="sidebar-sponsored" data-count={cards.length} data-context={context}
      {...hold}>
      <Link href={card.path} className="flex items-center gap-3" data-testid="sidebar-sponsored-card" data-kind={card.kind ?? "LISTING"} data-listing-id={card.listingId} data-slot={card.slot} onClick={(event) => openCard("SIDEBAR", card, event, onOpenListing)}>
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
            <button key={`${item.kind}-${item.listingId}`} type="button" className="grid w-6 place-items-center" aria-label={`الإعلان ${i + 1} من ${cards.length}`} aria-current={i === index} onClick={() => setIndex(i)}>
              <span aria-hidden className={`h-2 w-2 rounded-full ${i === index ? "bg-amber-500" : "bg-muted-foreground/30"}`} />
            </button>
          ))}
        </div>
      )}
    </aside>
  );
}

/** Every space sold for a conversation. The product or store promoted there is at the top, one at a time. */
const STRIP_SLOTS = ["HERO", "TOP_BAR", "FEATURED_STORE", "STORE_BOOST", "CATEGORY_SPONSORSHIP", "SEASONAL"] as const;
type StripSlot = (typeof STRIP_SLOTS)[number];
const HEADINGS: Partial<Record<StripSlot, string>> = { FEATURED_STORE: "متجر مميز", STORE_BOOST: "متاجر في سوقك", CATEGORY_SPONSORSHIP: "رعاية فئة", SEASONAL: "موسم" };

type StripProps = Opens & { conversationId?: string; onScreen?: OnScreen; onState?: (state: AdPlace) => void };

/**
 * The promoted ad above the conversation: one line outside the scrolling thread, so it never covers a message.
 * Its turn starts at a different space for each conversation, so every space that was sold is seen; an empty
 * one passes to the next. Results that already carry a labelled ad need none above them.
 */
export function SponsoredStrip({ resultsHaveAd, ...props }: StripProps & { resultsHaveAd?: boolean }) {
  useReport(Boolean(resultsHaveAd), true, props.onState);
  return resultsHaveAd ? null : <StripTurn key={props.onScreen?.key ?? ""} {...props} />;
}

function StripTurn({ onState, ...props }: StripProps) {
  const [start] = useState(() => (props.conversationId ? [...props.conversationId].reduce((sum, char) => sum + char.charCodeAt(0), 0) : Math.floor(Math.random() * STRIP_SLOTS.length)) % STRIP_SLOTS.length);
  const [passed, setPassed] = useState(0);
  const none = passed >= STRIP_SLOTS.length;
  useEffect(() => onState?.("PENDING"), []);
  useReport(none, false, onState);
  if (none) return null;
  const slot = STRIP_SLOTS[(start + passed) % STRIP_SLOTS.length]!;
  return <PromotedLine key={slot} slot={slot} {...props} onState={(state) => (state === "NONE" ? setPassed((value) => value + 1) : onState?.(state))} />;
}

function PromotedLine({ slot, conversationId, onScreen, onOpenListing, onState }: StripProps & { slot: StripSlot }) {
  const placement = usePlacement(slot, slot === "HERO" ? undefined : conversationId, undefined, onScreen);
  // A product that is in the results already leaves the line at once.
  const cards = placement.cards.filter((card) => !onScreen?.listingIds.includes(card.listingId));
  const { index, hold } = useRotation(cards.length, 7000);
  useReport(placement.settled, cards.length > 0, onState);
  const card = cards[index];
  const seen = useSeenCard(slot, card);
  if (!card) return null;
  const heading = HEADINGS[slot];
  const id = heading ? "conversation-ad-shelf" : "top-bar-sponsored";
  return (
    <aside ref={seen} className="ai-top-bar-ad" aria-label={heading ? `${heading} — إعلان ممول` : "إعلان ممول"} data-testid={id} data-placement={slot} {...hold}>
      <Link href={card.path} className="ai-top-bar-ad__link" data-testid={`${id}-card`} data-kind={card.kind ?? "LISTING"} data-listing-id={card.listingId} onClick={(event) => openCard(slot, card, event, onOpenListing)}>
        <span className="ai-top-bar-ad__image" aria-hidden>{card.imagePath ? <SmartImage key={card.listingId} src={card.imagePath} alt="" eager /> : null}</span>
        <span className="ai-top-bar-ad__body">
          <strong className="ai-top-bar-ad__title">{card.title}</strong>
          <span className="ai-top-bar-ad__meta">
            <span className="ai-top-bar-ad__label" data-testid={`${id}-label`}>{card.label}</span>
            {heading ? <span>{heading}</span> : null}
            {card.connectOfferId ? <span data-testid="conversation-ad-shelf-connect">{card.sellerName}</span> : card.kind === "STORE" ? <span>متجر على جاسم</span> : null}
            {card.kind !== "STORE" && card.offer ? <span data-testid="sponsored-offer">{card.offer.label}</span> : null}
          </span>
        </span>
        {card.kind !== "STORE" && card.price ? <bdi dir="ltr" className="num ai-top-bar-ad__price">{card.price} {card.currency}</bdi> : null}
        <ChevronLeft size={18} className="shrink-0" aria-hidden />
      </Link>
    </aside>
  );
}
