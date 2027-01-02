import { answerPayment, LastMessageContext } from "@/features/ai/pay-words";
import { COMPOSE_EVENT, ActiveConversationContext } from "@/features/ai/active-conversation-context";
import { commandTarget } from "@/features/ai/command-target";
import { checkoutMode } from "@/lib/commerce-mode";
import "./AiChat.css";
import "./PremiumMaterials.css";
import { useStableCallback } from "@/hooks/use-stable-callback";
import { VERIFICATION_BLOCK_MS, replyForTurn, unfinishedTurn, verificationPollInterval } from "@/features/ai/turn-recovery";
import { replacedTurns } from "@/features/ai/card-turns";
import { mergeStreamDelta, preserveInterruptedTurn, reconcileCompletedTurn, withOfferStates } from "@/features/ai/stream-ux";
import { createConversationFollower, evaluateConversationScroll } from "@/features/ai/conversation-scroll";
import { ConversationStageSteps } from "@/features/ai/ConversationStageSteps";
import { StreamStatusBanner } from "@/features/ai/StreamStatusBanner";
import * as Dialog from "@radix-ui/react-dialog";
import { ConversationSidebar } from "@/features/ai/ConversationSidebar";
import { UnfinishedOperations } from "@/features/ai/UnfinishedOperations";
import {
  clearGuestHandoff,
  decideGuestHandoff,
  historyOnlyTranscript,
  openGuestDraft,
  earlierGuestTopics,
  GUEST_HANDOFF_KEY,
  guestHandoffCards,
  guestHandoffMessages,
  isFinalHandoffRejection,
  isSafeGuestHandoffText,
  restoreGuestConversation,
} from "@/features/ai/conversation-storage";
import type {
  GuestAuthIntent,
  GuestContext,
} from "@/features/ai/conversation-storage";
import { ChatComposer, type ReasoningEffort } from "@/features/ai/ChatComposer";
import { publishCardSync, useCardSync } from "@/features/ai/card-sync";
import { isChatVideoFile, uploadChatVideo, uploadListingPhoto, uploadVisualSearchPhoto } from "@/features/listing-photo-upload";
import { isCatalogPdf, isPhotoZip, isPriceSheet, offerPhotosToCard, uploadCatalogPdf, uploadDocumentPdf } from "@/features/ai/catalog-import/upload";
import { DEFAULT_PHOTO_SEARCH_MESSAGE, NEUTRAL_PHOTO_MESSAGE, NEUTRAL_PHOTOS_MESSAGE, isSearchPhoto, markSearchPhoto, saleRequested } from "@/features/ai/visual-search-photo";
import { CardContinuityProvider, migrateCardContinuityScope } from "@/features/ai/surface/card-continuity";
import {
  ConversationItem,
  Welcome,
} from "@/features/ai/ConversationHistory";
import { retireWelcomeKey } from "@/features/ai/WelcomeSponsored";
import { InteractiveCircuitBg } from "@/features/ai/InteractiveCircuitBg";
import { LISTING_REQUEST, type ListingRequest } from "@/lib/listing-request";
import { HomeBanner, SidebarSponsored, SponsoredStrip, type AdPlace } from "@/features/ai/DisplaySponsored";
import { DemandAlertStrip } from "@/features/ai/DemandAlertStrip";
import { NewOrderStrip, OfferStrip } from "@/features/ai/DirectOrderCard";
import { BirdTurn, NoticeSlot } from "@/features/ai/NoticeSlot";
import { DeliveryJobs } from "@/features/ai/OrderCarrier";
import { JassimBirdGuestStrip, JassimBirdStrip, birdResumeWaiting } from "@/features/ai/JassimBird";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type UIEvent,
} from "react";

const LiveCall = lazy(() => import("@/features/ai/LiveCall").then((module) => ({ default: module.LiveCall })));
const UsageSidebarCard = lazy(() =>
  import("@/features/ai/UsageSidebarCard").then((m) => ({
    default: m.UsageSidebarCard,
  })),
);

const ChatPushPromptCard = lazy(() =>
  import("@/components/ChatPushPromptCard").then((m) => ({
    default: m.ChatPushPromptCard,
  })),
);

const MessageBubble = lazy(() =>
  import("@/features/ai/ConversationContent").then((m) => ({
    default: m.MessageBubble,
  })),
);
const NoticeOrder = lazy(() => import("./OrderDetails").then((m) => ({ default: m.OrderInlineSurface })));
const SponsoredProduct = lazy(() =>
  import("@/features/ai/ConversationContent").then((m) => ({
    default: m.SponsoredProduct,
  })),
);
const SearchRefinements = lazy(() =>
  import("@/features/ai/ConversationContent").then((m) => ({
    default: m.SearchRefinements,
  })),
);
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { AuthPage } from "@/pages/Auth";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  GitCompareArrows,
  LayoutGrid,
  Lightbulb,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  Search,
  Gift,
  ShoppingBag,
  ShoppingCart,
  Store,
  Settings,
  SquarePen,
  SlidersHorizontal,
  Trash2,
  UserRound,
  X,
  type LucideIcon,
} from "lucide-react";
import type { Listing } from "@workspace/api-client-react";
import { api, useAccount } from "@/account/Account";
import { useCart } from "@/cart/CartContext";
import { cn } from "@/lib/utils";
import { friendlyError } from "@/lib/errors";
import { iconButtonClass, buttonClass } from "@/ui/Button";
import { liveAvailable, type LiveChat } from "@/features/ai/live-call";
import { ErrorState, Skeleton } from "@/ui/Feedback";
import { ConfirmDialog, Sheet } from "@/ui/Sheet";
import { MarketChip } from "@/features/MarketSelector";
import { Avatar, SmartImage } from "@/ui/Media";
import { DinarMark, DinarWordmark } from "@/ui/DinarMark";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  addAiListingToCartAction,
  normalizeDetail,
  sendAiConversationTurn,
  sendGuestTurn,
  cancelAiConversationTurn,
  aiQueryKeys,
  useCreateAiConversation,
  useCopyAiConversation,
  useDeleteAiConversation,
  useRenameAiConversation,
  createAiGuestHandoff,
  useGetAiConversation,
  useGetAiConversations,
  type AiUiBlock,
  type AiMessage,
  type AiStreamEvent,
} from "@/features/ai/ai-api";
import { latestCardReference } from "@/features/ai/card-reference";
import type { LocationSubmission } from "@/features/ai/delivery-types";

type PendingGuestHandoff = {
  handoffId: string;
  marketId: string;
  targetUserId: string;
  messages: AiMessage[];
  authIntent?: GuestAuthIntent;
};

const UNSENT_DRAFT_KEY = "dinar-unsent-draft";
const CALL_NEEDS_ACCOUNT = "المكالمة معي تحتاج حسابًا. أنشئ حسابك من البطاقة أدناه، أو سجّل دخولك إن كان لديك حساب، ثم اضغط زر المكالمة.";
/** The draft stashed by a cart link before its navigation, removed once read. */
/** The price file shown last in this conversation, if any; its card says whether it is still under review. */
function lastCatalogImport(messages: AiMessage[]): string | undefined {
  for (const message of [...messages].reverse())
    for (const block of message.blocks)
      if (block.type === "SURFACE" && block.payload.surface === "CATALOG_IMPORT" && typeof block.payload.importId === "string") return block.payload.importId;
  return undefined;
}
function takeStashedDraft(): string {
  try {
    const value = sessionStorage.getItem(UNSENT_DRAFT_KEY) ?? "";
    sessionStorage.removeItem(UNSENT_DRAFT_KEY);
    return value;
  } catch {
    return "";
  }
}

export default function AiPage() {
  useEffect(() => {
    // dinar-idle-route-prefetch: warm secondary route chunks only on unconstrained networks when Save-Data is off
    const nav = navigator as Navigator & {
      connection?: { saveData?: boolean; effectiveType?: string };
    };
    if (nav.connection?.saveData) return;
    if (nav.connection?.effectiveType && ["slow-2g", "2g", "3g"].includes(nav.connection.effectiveType)) return;
    // Warm conversation renderer after first-visit LCP settles, and secondary pages much later when completely idle
    const convTimer = window.setTimeout(() => {
      const warmConversation = () => {
        void import("@/features/ai/ConversationContent");
      };
      if ("requestIdleCallback" in window) {
        (window as Window & { requestIdleCallback: (cb: () => void) => number }).requestIdleCallback(warmConversation);
      } else {
        warmConversation();
      }
    }, 3600);
    const routeTimer = window.setTimeout(() => {
      const warmRoutes = () => {
        void import("./Account");
        void import("./Connect");
      };
      if ("requestIdleCallback" in window) {
        (window as Window & { requestIdleCallback: (cb: () => void) => number }).requestIdleCallback(warmRoutes);
      } else {
        warmRoutes();
      }
    }, 8000);
    return () => {
      window.clearTimeout(convTimer);
      window.clearTimeout(routeTimer);
    };
  }, []);
  const [backdropReady, setBackdropReady] = useState(false);
  useEffect(() => {
    const frame = window.requestAnimationFrame(() => setBackdropReady(true));
    return () => window.cancelAnimationFrame(frame);
  }, []);
  const [reasoningEffort, setReasoningEffort] =
    useState<ReasoningEffort>("medium");
  const [modelPreference, setModelPreference] =
    useState<"DEFAULT" | "PREMIUM_TRIAL">("DEFAULT");
  const {
    user,
    market,
    marketChosen,
    checkoutEnabled,
    directOrders,
    birdOnRequest,
    refresh,
    refreshMarkets,
    loading: accountLoading,
    verifying: identityVerifying,
  } = useAccount();
  const [routeLocation] = useLocation();
  const authRoute = routeLocation === "/login" ? "login" : routeLocation === "/register" ? "register" : null;
  const queryClient = useQueryClient();
  const sending = useRef(false);
  const creating = useRef(false);
  const previousScope = useRef<string | undefined>(undefined);
  const guestMarketResumeInProgress = useRef(false);
  const loadedGuestMarket = useRef<string | undefined>(undefined);
  const guestContext = useRef<GuestContext>({});
  const guestHandoffId = useRef<string | undefined>(undefined);
  const authIntent = useRef<GuestAuthIntent | null>(null);
  const guestHandoffToResume = useRef<PendingGuestHandoff | null>(null);
  const guestHandoffInProgress = useRef(false);
  /** The identity whose guest handoff has been decided on this page; decided once per identity. */
  const handoffDecidedFor = useRef<string | undefined>(undefined);
  const [activeId, setActiveId] = useState<string>();
  const ordersEntryHandled = useRef(false);
  const sellEntryHandled = useRef(false);
  const askEntryHandled = useRef(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem("dinar-ai-sidebar-collapsed") === "true";
    } catch {
      return false;
    }
  });
  const [contextOpen, setContextOpen] = useState(true);
  const [contextDrawerOpen, setContextDrawerOpen] = useState(false);
  const [showAllConversations, setShowAllConversations] = useState(false);
  const [online, setOnline] = useState(navigator.onLine);
  const [draft, setDraft] = useState("");
  const [selectedPhotos, setSelectedPhotos] = useState<File[]>([]);
  const uploadedPhotoPaths = useRef(new Map<File, string>());
  const [historyQuery, setHistoryQuery] = useState("");
  const [historySearchOpen, setHistorySearchOpen] = useState(false);
  // An advertised product opened from the sidebar: its card shows in the conversation, nothing is sent.
  const [adProduct, setAdProduct] = useState<{ id: string; label: string }>();
  useEffect(() => {
    try {
      window.localStorage.setItem("dinar-ai-sidebar-collapsed", String(sidebarCollapsed));
    } catch {
      // Sidebar state is only a convenience preference.
    }
  }, [sidebarCollapsed]);
  const [visibleMessageCount, setVisibleMessageCount] = useState(40);
  const [showJumpToBottom, setShowJumpToBottom] = useState(false);
  const [canScrollUp, setCanScrollUp] = useState(false);
  const [addingListingId, setAddingListingId] = useState<string>();
  // Screen-reader confirmation of a server-confirmed cart add (the receipt is also in the thread).
  const [cartNotice, setCartNotice] = useState("");
  // A stored cart receipt is returned again on every retry. It is shown and acknowledged once.
  const confirmedReceipts = useRef<Set<string>>(new Set());
  const { refreshFromServer: refreshCartFromServer, unitCount } = useCart();
  const [conversationToDelete, setConversationToDelete] = useState<{
    id: string;
    title: string;
  } | null>(null);
  const [deleteConversationError, setDeleteConversationError] = useState("");
  const [localMessages, setLocalMessages] = useState<AiMessage[] | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [stage, setStage] = useState<
    "understanding" | "searching" | "searchingWeb" | "uploading" | null
  >(null);
  const [error, setError] = useState("");
  const [pdfUploading, setPdfUploading] = useState("");
  const [guestHandoffFailed, setGuestHandoffFailed] = useState(false);
  /** A request left behind by a move into another market: offered again, never resumed by itself. */
  const [crossMarketOffer, setCrossMarketOffer] = useState<{ request: string } | null>(null);
  const [guestHandoffRetry, setGuestHandoffRetry] = useState(0);
  const [failedTurn, setFailedTurn] = useState<{
    text: string;
    messageId: string;
    conversationId?: string;
    imageObjectPaths?: string[];
  } | null>(null);
  /** A turn the server may have recorded whose response never arrived; never claimed as failed. */
  const [verifyingTurn, setVerifyingTurn] = useState<{
    text: string;
    messageId: string;
    conversationId: string;
    startedAt: number;
  } | null>(null);
  /** Counts signals that say "re-read the server": another tab, focus, or a card expiry. */
  const [externalCardSync, setExternalCardSync] = useState(0);
  const localMessagesRef = useRef<AiMessage[] | null>(null);
  localMessagesRef.current = localMessages;
  const conversationViewportRef = useRef<HTMLDivElement>(null);
  const conversationSearchRef = useRef<HTMLInputElement>(null);
  const contextButtonRef = useRef<HTMLButtonElement>(null);
  const focusConversationSearchOnOpen = useRef(false);
  const threadContentRef = useRef<HTMLDivElement>(null);
  const shouldAutoFollow = useRef(true);
  const previousScrollHeight = useRef<number | null>(null);
  const [follower] = useState(() => createConversationFollower(() => {
    shouldAutoFollow.current = false;
    setShowJumpToBottom(true);
  }));
  useEffect(() => follower.stop, [follower]);
  /** While a reply is written, and just after for its last lines and cards, the thread glides. */
  const glideUntil = useRef(0);
  const userScrollUntil = useRef(0);
  /** The viewport geometry at the previous scroll event (W02-ULTRA scroll stability). */
  const lastScrollGeometry = useRef<{ top: number; height: number; client: number } | null>(null);
  const touchOrigin = useRef<{ x: number; y: number } | null>(null);
  const requestEpoch = useRef(0);
  const activeStream = useRef<{ controller: AbortController; dispatched: boolean; stoppable: boolean; turn?: { conversationId: string; messageId: string } } | null>(null);
  useEffect(() => () => {
    requestEpoch.current++;
    activeStream.current?.controller.abort();
  }, []);
  const initializedId = useRef<string | undefined>(undefined);
  // Verification blocks a new send in this conversation only while automatic verification
  // reads are still running (turn-recovery budget). After that the composer is usable again;
  // «تحقق من النتيجة» stays available and nothing is ever resent automatically.
  const [, setVerificationTick] = useState(0);
  useEffect(() => {
    if (!verifyingTurn) return;
    const remaining = VERIFICATION_BLOCK_MS - (Date.now() - verifyingTurn.startedAt);
    if (remaining <= 0) return;
    const timer = setTimeout(() => setVerificationTick((value) => value + 1), remaining + 50);
    return () => clearTimeout(timer);
  }, [verifyingTurn]);
  const verifyingActiveTurn = Boolean(
    verifyingTurn &&
      verifyingTurn.conversationId === activeId &&
      Date.now() - verifyingTurn.startedAt < VERIFICATION_BLOCK_MS,
  );
  const conversations = useGetAiConversations({ enabled: Boolean(user) });
  const detail = useGetAiConversation(activeId, {
    enabled: Boolean(user && activeId),
    refetchInterval: verifyingActiveTurn && verifyingTurn
      ? () => verificationPollInterval(verifyingTurn.startedAt) : false,
  });
  const createConversation = useCreateAiConversation();
  const copyConversation = useCopyAiConversation();
  const deleteConversation = useDeleteAiConversation();
  const renameConversation = useRenameAiConversation();
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  useEffect(() => {
    setModelPreference("DEFAULT");
  }, [user?.id, market?.id]);

  // G-13: whether the server offers PDF catalog import (off by default in 1.0).
  const [catalogImportOn, setCatalogImportOn] = useState(false);
  // «جاسم يقرأ PDF» (DINAR_PDF_READ): any PDF is read and can be asked about.
  const [pdfReadOn, setPdfReadOn] = useState(false);
  const [sheetImportOn, setSheetImportOn] = useState(false);
  const [sheetPhotosOn, setSheetPhotosOn] = useState(false);
  const [liveOffered, setLiveOffered] = useState(false);
  const [calling, setCalling] = useState(false);
  const [callMuted, setCallMuted] = useState(false);
  // A visitor pressed the call button: show Jassim's sentence, not the end of the long card under it.
  const [callAsked, setCallAsked] = useState(0);
  useEffect(() => {
    if (!callAsked) return;
    const cards = conversationViewportRef.current?.querySelectorAll('[data-testid="guest-sign-in-card"]');
    cards?.[cards.length - 1]?.closest('[data-testid^="message-assistant-"]')?.scrollIntoView({ block: "start" });
  }, [callAsked]);
  useEffect(() => {
    let current = true;
    void liveAvailable().then((offered) => { if (current) setLiveOffered(offered); });
    return () => { current = false; };
  }, [user?.id]);
  useEffect(() => {
    let alive = true;
    fetch("/api/auth/me", { credentials: "include" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { catalogImport?: boolean; pdfRead?: boolean; sheetImport?: boolean; sheetPhotos?: boolean } | null) => {
        if (!alive) return;
        setCatalogImportOn(data?.catalogImport === true);
        setPdfReadOn(data?.pdfRead === true);
        setSheetImportOn(data?.sheetImport === true);
        setSheetPhotosOn(data?.sheetPhotos === true);
      })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);
  const conversationList = useMemo(
    () => conversations.data ?? [],
    [conversations.data],
  );
  const filteredConversations = useMemo(() => {
    const query = historyQuery.trim().toLocaleLowerCase();
    if (!query) return conversationList;
    return conversationList.filter((item) =>
      item.title.toLocaleLowerCase().includes(query),
    );
  }, [conversationList, historyQuery]);
  // The list opens on the last seven days; «عرض الكل» brings the rest. With nothing recent, the newest five.
  const visibleConversations = useMemo(() => {
    if (showAllConversations || historyQuery.trim()) return filteredConversations;
    const now = new Date();
    const since = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 7).getTime();
    const recent = filteredConversations.filter((item) => new Date(item.updatedAt).getTime() >= since);
    return recent.length ? recent.slice(0, 30) : filteredConversations.slice(0, 5);
  }, [filteredConversations, historyQuery, showAllConversations]);
  const repeatedTitles = useMemo(() => {
    const seen = new Set<string>();
    return new Set((conversations.data ?? []).map((item) => item.title).filter((title) => seen.has(title) || !seen.add(title)));
  }, [conversations.data]);
  const conversationGroups = useMemo(() => {
    const now = new Date();
    const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startOfYesterday = startOfToday - 24 * 60 * 60 * 1000;
    const labels = ["اليوم", "أمس", "آخر 7 أيام", "آخر 30 يومًا", "أقدم"];
    const grouped = new Map(labels.map((label) => [label, [] as typeof visibleConversations]));
    for (const conversation of visibleConversations) {
      const updated = new Date(conversation.updatedAt).getTime();
      const label =
        updated >= startOfToday ? labels[0] :
        updated >= startOfYesterday ? labels[1] :
        updated >= startOfToday - 7 * 24 * 60 * 60 * 1000 ? labels[2] :
        updated >= startOfToday - 30 * 24 * 60 * 60 * 1000 ? labels[3] : labels[4];
      grouped.get(label)!.push(conversation);
    }
    return [...grouped].filter(([, conversations]) => conversations.length > 0);
  }, [visibleConversations]);
  const activeConversation = detail.data;
  const messages = useMemo(
    () => (localMessages ? withOfferStates(localMessages, activeConversation?.messages) : (activeConversation?.messages ?? [])),
    [localMessages, activeConversation?.messages],
  );
  // What the ads read: the newest results on screen (their words, their listings, and whether an ad is among them).
  const onScreen = useMemo(() => {
    for (let index = messages.length - 1; index >= 0; index -= 1)
      for (const block of messages[index]!.blocks ?? []) {
        const listings = block.type === "LISTING_RESULTS" ? ((block.payload.listings ?? []) as Listing[]) : [];
        const searched = block.type === "LISTING_RESULTS" ? (block.payload.searchState as { search?: string } | undefined)?.search : undefined;
        if (listings.length || searched)
          return {
            key: String(block.payload.resultSetId ?? messages[index]!.id),
            search: (block.payload.searchState as { search?: string } | undefined)?.search || undefined,
            listingIds: listings.map((listing) => listing.id),
            hasAd: listings.some((listing) => (listing as { isSponsored?: boolean }).isSponsored),
          };
      }
    return undefined;
  }, [messages]);
  // Above a conversation there is one thing at a time: what waits for this person, else the bird, else one ad.
  const [topAd, setTopAd] = useState<AdPlace>("PENDING");
  const [notices, setNotices] = useState(0);
  // The sidebar's ad is asked for after the main one is known, so the two are never the same product;
  // while a new one is being chosen above, the card already in the sidebar stays.
  const sidebarAd = useRef<{ onScreen: typeof onScreen; refreshKey: string } | null>(null);
  if (topAd !== "PENDING" || (messages.length > 0 && notices > 0))
    sidebarAd.current = { onScreen, refreshKey: `${messages.length}:${String((messages.at(-1) as { id?: unknown } | undefined)?.id ?? "")}` };
  const [allNotices, setAllNotices] = useState(false);
  const [updateLines, setUpdateLines] = useState(0);
  const showWelcome =
    messages.length === 0 && !detail.isLoading && !detail.isError;
  const visibleMessages = messages.slice(-visibleMessageCount);
  // A card whose button was pressed gives its place to the card that answers it.
  const replaced = useMemo(() => replacedTurns(messages, streaming), [messages, streaming]);
  const hasOlderMessages = messages.length > visibleMessages.length;
  useLayoutEffect(() => {
    if (!focusConversationSearchOnOpen.current || !historySearchOpen) return;
    const compactLayout = window.matchMedia("(max-width: 1023px)").matches;
    if (compactLayout && !sidebarOpen) return;
    focusConversationSearchOnOpen.current = false;
    conversationSearchRef.current?.focus();
  }, [historySearchOpen, sidebarOpen]);

  useEffect(() => {
    if (accountLoading || !market) return;
    // On the in-chat login/registration page nothing of the guest transcript is on screen: the
    // handoff is decided by the conversation page the user returns to after signing in, as before.
    if (authRoute) return;
    try {
      if (user) {
        // Decided once, when this identity appears: afterwards the messages on screen are the
        // account's own and are never re-sent as a guest transcript.
        if (streaming || handoffDecidedFor.current === user.id) return;
        handoffDecidedFor.current = user.id;
        const cameFromGuest =
          previousScope.current === `guest:${market.id}` ||
          loadedGuestMarket.current === market.id;
        const decision = decideGuestHandoff({
          userId: user.id,
          marketId: market.id,
          raw: sessionStorage.getItem(GUEST_HANDOFF_KEY),
          cameFromGuest,
          localMessages,
        });
        if (decision.kind === "CAPTURE_HISTORY_ONLY") {
          // Another market: only the words move, under the account's market. Nothing commercial
          // (results, cards, prices, the pending action) moves or resumes; the action is offered.
          const transcript = historyOnlyTranscript({
            messages: decision.messages,
            marketChosen: decision.marketChosen,
            marketName: market.countryNameAr,
            ...(decision.pendingRequest ? { pendingRequest: decision.pendingRequest } : {}),
          });
          const handoffId = crypto.randomUUID();
          const snapshot: PendingGuestHandoff = {
            handoffId,
            marketId: market.id,
            targetUserId: user.id,
            messages: transcript,
          };
          guestHandoffId.current = handoffId;
          guestHandoffToResume.current = snapshot;
          setCrossMarketOffer(decision.pendingRequest ? { request: decision.pendingRequest } : null);
          setLocalMessages(transcript);
          sessionStorage.setItem(
            GUEST_HANDOFF_KEY,
            JSON.stringify({ marketId: market.id, handoffId, targetUserId: user.id, messages: transcript, context: {} }),
          );
        } else if (decision.kind === "CAPTURE") {
          const { messages: transcript, saved } = decision;
          const handoffId =
            saved?.handoffId ?? guestHandoffId.current ?? crypto.randomUUID();
          const intentCandidate =
            authIntent.current?.marketId === market.id
              ? authIntent.current
              : saved?.authIntent;
          const intentMessage = intentCandidate
            ? transcript.find(
                (message) =>
                  message.id === intentCandidate.messageId &&
                  message.role === "USER",
              )
            : undefined;
          const snapshot: PendingGuestHandoff = {
            handoffId,
            marketId: market.id,
            targetUserId: user.id,
            messages: transcript,
            ...(intentMessage && intentCandidate
              ? {
                  authIntent: {
                    messageId: intentMessage.id,
                    marketId: market.id,
                    message: intentMessage.body,
                    ...(intentCandidate.listingId ? { listingId: intentCandidate.listingId } : {}),
                  },
                }
              : {}),
          };
          guestHandoffId.current = handoffId;
          guestHandoffToResume.current = snapshot;
          setLocalMessages(transcript);
          // Bound to this account: a reload resumes it, any other identity discards it.
          sessionStorage.setItem(
            GUEST_HANDOFF_KEY,
            JSON.stringify({
              marketId: market.id,
              handoffId,
              targetUserId: user.id,
              messages: transcript,
              context: {},
              authIntent: snapshot.authIntent
                ? {
                    messageId: snapshot.authIntent.messageId,
                    marketId: snapshot.authIntent.marketId,
                    ...(snapshot.authIntent.listingId ? { listingId: snapshot.authIntent.listingId } : {}),
                  }
                : undefined,
            }),
          );
        } else {
          if (decision.kind === "MARKET_CHANGED")
            setError("لم أنقل المحادثة لأن سوقها لا يطابق السوق الحالي.");
          if (decision.kind === "MARKET_CHANGED" || decision.clearStored)
            clearGuestHandoff();
          guestHandoffToResume.current = null;
          if (cameFromGuest) setLocalMessages(null);
        }
        authIntent.current = null;
        guestContext.current = {};
        loadedGuestMarket.current = undefined;
        return;
      }
      handoffDecidedFor.current = undefined;
      if (loadedGuestMarket.current && loadedGuestMarket.current !== market.id && localMessages?.length) {
        // The visitor changed market: their words stay on screen; what was searched in the other
        // market (results, the pending purchase) does not follow them.
        loadedGuestMarket.current = market.id;
        guestContext.current = {};
        authIntent.current = null;
      } else if (loadedGuestMarket.current !== market.id) {
        loadedGuestMarket.current = market.id;
        const restored = restoreGuestConversation(
          sessionStorage.getItem(GUEST_HANDOFF_KEY),
          market.id,
        );
        // A record already bound to an account is that account's; a guest never sees it.
        const saved = restored?.targetUserId ? null : restored;
        if (restored?.targetUserId) clearGuestHandoff();
        guestHandoffId.current = saved?.handoffId ?? crypto.randomUUID();
        guestContext.current = saved?.context ?? {};
        authIntent.current = saved?.authIntent ?? null;
        setLocalMessages(saved?.messages ?? []);
        return;
      }
      // Only a real guest transcript is stored; an empty one leaves no marker behind.
      if (!localMessages?.length) {
        if (localMessages) clearGuestHandoff();
      } else
        sessionStorage.setItem(
          GUEST_HANDOFF_KEY,
          JSON.stringify({
            marketId: market.id,
            marketChosen,
            messages: localMessages,
            context: guestContext.current,
            handoffId: guestHandoffId.current ?? crypto.randomUUID(),
            authIntent: authIntent.current
              ? {
                  messageId: authIntent.current.messageId,
                  marketId: authIntent.current.marketId,
                  ...(authIntent.current.listingId ? { listingId: authIntent.current.listingId } : {}),
                }
              : undefined,
          }),
        );
    } catch {
      /* Private browsing/storage quota must not interrupt a live turn. */
    }
  }, [user?.id, market?.id, accountLoading, localMessages, streaming, authRoute, marketChosen]);

  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    let frame = 0;
    const syncViewport = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        document.documentElement.style.setProperty(
          "--chat-visual-height",
          `${Math.round(viewport.height)}px`,
        );
        // An on-screen keyboard shrinks the visual viewport well below the layout one.
        setKeyboardOpen(window.innerHeight - viewport.height > 140);
      });
    };
    syncViewport();
    viewport.addEventListener("resize", syncViewport);
    viewport.addEventListener("scroll", syncViewport);
    window.addEventListener("orientationchange", syncViewport);
    return () => {
      cancelAnimationFrame(frame);
      viewport.removeEventListener("resize", syncViewport);
      viewport.removeEventListener("scroll", syncViewport);
      window.removeEventListener("orientationchange", syncViewport);
      document.documentElement.style.removeProperty("--chat-visual-height");
    };
  }, []);

  useEffect(() => {
    const toggle = () => {
      if (window.matchMedia("(max-width: 1023px)").matches)
        setSidebarOpen((value) => !value);
    };
    window.addEventListener("dinar:history", toggle);
    return () => window.removeEventListener("dinar:history", toggle);
  }, []);

  useEffect(() => {
    // A guest's account button summons the sign-in card in this conversation (no page change),
    // so the transcript and any pending action stay on screen and resume after sign-in.
    const open = (surface: "ACCOUNT" | "SETTINGS" | "AUTH", authMode?: "LOGIN" | "REGISTER", forCall = false) => {
      shouldAutoFollow.current = !forCall;
      if (forCall) setCallAsked((count) => count + 1);
      userScrollUntil.current = 0;
      // On a guest's screen ACCOUNT and AUTH are the same sign-in card: never stack a second one.
      const same = (shown: string | undefined) =>
        shown === surface ||
        (surface !== "SETTINGS" && !user && (shown === "AUTH" || shown === "ACCOUNT"));
      setLocalMessages((prior) => {
        const list = prior ?? activeConversation?.messages ?? [];
        if (
          list
            .at(-1)
            ?.blocks.some(
              (block) =>
                block.type === "SURFACE" && same(block.payload.surface),
            )
        )
          return list;
        return [
          ...list,
          {
            id: crypto.randomUUID(),
            role: "ASSISTANT",
            body:
              surface === "AUTH"
                ? forCall
                  ? CALL_NEEDS_ACCOUNT
                  : authMode === "REGISTER"
                  ? "أنشئ حسابك من البطاقة أدناه، وستبقى محادثتك كما هي."
                  : "سجّل دخولك من البطاقة أدناه، وستتابع من حيث توقفت."
                : surface === "ACCOUNT"
                  ? "حسابك"
                  : "الإعدادات",
            createdAt: new Date().toISOString(),
            blocks: [
              {
                type: "SURFACE",
                version: 1,
                payload: {
                  resultSetId: crypto.randomUUID(),
                  listings: [],
                  surface,
                  ...(authMode ? { authMode } : {}),
                },
              },
            ],
          },
        ];
      });
    };
    const account = () => (user ? open("ACCOUNT") : open("AUTH", "LOGIN"));
    const settings = () => open("SETTINGS");
    // «dinar:auth» is cancelable: a handled event tells a link not to leave the conversation.
    const auth = (event: Event) => {
      const detail = (event as CustomEvent<{ mode?: string; forCall?: boolean }>).detail;
      const mode = detail?.mode === "REGISTER" ? "REGISTER" : "LOGIN";
      event.preventDefault();
      if (user) open("ACCOUNT");
      else open("AUTH", mode, detail?.forCall === true);
    };
    window.addEventListener("dinar:account", account);
    window.addEventListener("dinar:settings", settings);
    window.addEventListener("dinar:auth", auth);
    return () => {
      window.removeEventListener("dinar:account", account);
      window.removeEventListener("dinar:settings", settings);
      window.removeEventListener("dinar:auth", auth);
    };
  }, [activeConversation, user?.id]);

  const scope = `${user?.id ?? "guest"}:${market?.id ?? ""}`;
  useEffect(() => {
    if (accountLoading || !market) return;
    const restoringTargetedHandoff =
      Boolean(user) &&
      guestHandoffToResume.current?.targetUserId === user?.id;
    const resumingGuestMarket =
      guestMarketResumeInProgress.current &&
      previousScope.current?.startsWith("guest:") === true &&
      scope.startsWith("guest:");
    // A confirmed market switch moves the open conversation to the new market, and MarketSurface
    // stores it under the new market's key before refreshing: keep it on screen, not a reload.
    let movedWithMarketSwitch = false;
    try {
      movedWithMarketSwitch =
        Boolean(user && activeId) &&
        previousScope.current?.startsWith(`${user!.id}:`) === true &&
        localStorage.getItem(`dinar-conversation:${user!.id}:${market.id}`) === activeId;
    } catch {
      movedWithMarketSwitch = false;
    }
    if (
      previousScope.current &&
      previousScope.current !== scope &&
      !(previousScope.current === `guest:${market.id}` && user) &&
      !restoringTargetedHandoff &&
      !resumingGuestMarket &&
      !(previousScope.current.startsWith("guest:") && scope.startsWith("guest:")) &&
      !movedWithMarketSwitch
    ) {
      setActiveId(undefined);
      initializedId.current = undefined;
      setLocalMessages(null);
      guestContext.current = {};
      guestHandoffId.current = undefined;
      authIntent.current = null;
      guestHandoffToResume.current = null;
      guestHandoffInProgress.current = false;
      setGuestHandoffFailed(false);
      setError("");
      setDraft("");
      setHistoryQuery("");
      setFailedTurn(null);
      setVerifyingTurn(null);
      setExternalCardSync(0);
      requestEpoch.current += 1;
      activeStream.current?.controller.abort();
      activeStream.current = null;
      sending.current = false;
      creating.current = false;
      setStreaming(false);
      setStage(null);
      setAddingListingId(undefined);
    }
    previousScope.current = scope;
  }, [scope, accountLoading, market?.id]);

  const historyScope =
    user && market ? `dinar-conversation:${user.id}:${market.id}` : null;
  // Whop phase 2: the payment page returns to `/?checkout=<id>&conversation=<id>`. The URL only
  // points; the paid state shown is the server's record of Whop's signed confirmation.
  const [checkoutReturn] = useState<{ subscriptionId: string; conversationId?: string } | null>(() => {
    if (typeof window === "undefined") return null;
    const params = new URLSearchParams(window.location.search);
    const subscriptionId = params.get("checkout");
    if (!subscriptionId || !/^[0-9a-f-]{36}$/.test(subscriptionId)) return null;
    return { subscriptionId, conversationId: params.get("conversation") ?? undefined };
  });
  const [checkoutNotice, setCheckoutNotice] = useState("");
  useEffect(() => {
    // Only the buyer's own conversation is opened (the list is the server's, owner-scoped).
    if (checkoutReturn?.conversationId && conversationList.some((item) => item.id === checkoutReturn.conversationId)) setActiveId(checkoutReturn.conversationId);
  }, [checkoutReturn, conversationList]);
  useEffect(() => {
    if (!checkoutReturn || !user) return;
    let stopped = false;
    let attempts = 0;
    const check = async () => {
      attempts += 1;
      try {
        const response = await fetch(`/api/business/subscription-checkout/${encodeURIComponent(checkoutReturn.subscriptionId)}`, { credentials: "include" });
        if (!response.ok) return setCheckoutNotice("تعذر العثور على عملية الدفع هذه.");
        const body = (await response.json()) as { paid?: boolean; status?: string; planName?: string };
        if (stopped) return;
        if (body.paid) window.dispatchEvent(new Event("jassim-payment-confirmed"));
        if (body.paid) return setCheckoutNotice(`تم تأكيد الدفع، واشتراكك «${body.planName ?? ""}» نشط الآن.`);
        if (body.status === "PAYMENT_FAILED") return setCheckoutNotice("لم يكتمل الدفع؛ لم تُفعَّل الخطة. يمكنك المحاولة مرة أخرى من المحادثة.");
        setCheckoutNotice("بانتظار تأكيد الدفع… لن تُفعَّل الخطة قبل وصول تأكيد الدفع.");
        if (attempts < 12) setTimeout(() => void (stopped || check()), 5000);
      } catch {
        if (!stopped) setCheckoutNotice("تعذر التحقق من حالة الدفع الآن.");
      }
    };
    void check();
    try {
      window.history.replaceState(null, "", window.location.pathname);
    } catch {
      /* the pointer stays in the URL; harmless */
    }
    return () => {
      stopped = true;
    };
  }, [checkoutReturn, user]);
  useEffect(() => {
    // Resuming the last conversation is for a page that has none. A conversation the page is
    // already starting (an entry link such as /orders, or a first message) owns the view: a
    // restore landing mid-create would switch to the old conversation, and the stale transcript
    // reset that follows could drop the new conversation's answer (F5-25).
    if (!historyScope || creating.current) return;
    let saved: string | null = null;
    try {
      saved = localStorage.getItem(historyScope);
    } catch {
      return;
    }
    if (
      !activeId &&
      saved &&
      conversationList.some((item) => item.id === saved)
    )
      setActiveId(saved);
  }, [historyScope, conversationList, activeId]);
  useEffect(() => {
    try {
      if (historyScope && activeId)
        localStorage.setItem(historyScope, activeId);
    } catch {
      /* History remains on the server. */
    }
  }, [historyScope, activeId]);

  useEffect(() => {
    if (activeId !== initializedId.current) {
      initializedId.current = undefined;
      setLocalMessages(null);
    }
    if (!activeConversation || !activeId) return;
    if (initializedId.current !== activeId) {
      initializedId.current = activeId;
      setLocalMessages(activeConversation.messages);
      return;
    }
    // A sibling tab, a focus return or a card expiry asked for a re-read: adopt the server's
    // messages once they are at least as new as what is on screen, so a settled card is never
    // revived from a local copy and an in-flight turn is never rolled back.
    if (!externalCardSync) return;
    if (streaming || sending.current || creating.current || failedTurn || verifyingTurn)
      return;
    const newest = (list: AiMessage[]) =>
      list.reduce(
        (latest, message) => Math.max(latest, Date.parse(message.createdAt) || 0),
        0,
      );
    if (newest(activeConversation.messages) < newest(localMessagesRef.current ?? []))
      return;
    setLocalMessages(activeConversation.messages);
  }, [activeConversation, activeId, externalCardSync, streaming, failedTurn, verifyingTurn]);

  useEffect(() => {
    setVisibleMessageCount(40);
    setError("");
    setFailedTurn(null);
    setVerifyingTurn(null);
    shouldAutoFollow.current = true;
    userScrollUntil.current = 0;
    setShowJumpToBottom(false);
    setCanScrollUp(false);
    setCanScrollUp(false);
  }, [activeId]);

  useEffect(() => {
    if (!activeConversation || !activeId || streaming || sending.current) return;
    const pending = unfinishedTurn(activeConversation.messages);
    const checkedTurn = verifyingTurn?.conversationId === activeId
      ? activeConversation.messages.find((message) => message.id === verifyingTurn.messageId)
      : activeConversation.messages.at(-1);
    if (!pending && checkedTurn?.role === "USER" && checkedTurn.turnStatus === "failed" && !replyForTurn(activeConversation.messages, checkedTurn.id)) {
      setLocalMessages(activeConversation.messages);
      setVerifyingTurn(null);
      setFailedTurn(null);
      setError("لم يكتمل الرد المحفوظ في جاسم. لم نُعِد إرسال طلبك. راجع سجل الإجراءات قبل إرسال طلب جديد.");
      return;
    }
    if (verifyingTurn?.conversationId === activeId && replyForTurn(activeConversation.messages, verifyingTurn.messageId)) {
      setLocalMessages(activeConversation.messages);
      setVerifyingTurn(null);
      setFailedTurn(null);
      setError("");
      return;
    }
    if (pending && pending.id !== verifyingTurn?.messageId) {
      setVerifyingTurn({ text: pending.body, messageId: pending.id, conversationId: activeId, startedAt: Date.now() });
      setError("طلبك محفوظ في جاسم ونتحقق من نتيجته. لا حاجة لإعادة الإرسال.");
    }
    if (pending?.turnStatus === "uncertain") {
      setError("نتيجة التنفيذ غير مؤكدة في سجل جاسم. لم نُعِد إرسال طلبك؛ راجع سجل الإجراءات والطلبات قبل أي محاولة جديدة.");
    }
  }, [activeConversation, activeId, streaming, verifyingTurn?.messageId]);

  // What is read from its first line, not from its last: cards taller than the screen, and details opened by a
  // tap. It is held there while it loads; the reader's own hand ends the hold at once.
  const HOLD_MS = 4000;
  const held = useRef<{ place: () => Element | null; until: number } | null>(null);
  const holdStart = (viewport: HTMLElement) => {
    if (!held.current) return false;
    if (Date.now() > held.current.until) {
      held.current = null;
      return false;
    }
    shouldAutoFollow.current = false;
    follower.stop();
    const place = held.current.place();
    if (place?.isConnected) viewport.scrollTop += place.getBoundingClientRect().top - viewport.getBoundingClientRect().top - 16;
    return true;
  };
  // Written text keeps its end in view, and a reader who moved is left where they are.
  const freshAnswer = useRef(false);
  const startOfLongAnswer = (viewport: HTMLElement) => {
    if (!freshAnswer.current || !shouldAutoFollow.current || !messages.at(-1)?.blocks.length) return false;
    const answer = [...viewport.querySelectorAll<HTMLElement>('[data-testid^="message-assistant-"]')].at(-1);
    if (!answer || answer.offsetHeight <= viewport.clientHeight) return false;
    const written = [...answer.querySelectorAll<HTMLElement>(".ai-assistant-text")].reduce((sum, text) => sum + text.offsetHeight, 0);
    if (written > viewport.clientHeight / 2) return false;
    freshAnswer.current = false;
    const id = answer.dataset.testid;
    held.current = { place: () => viewport.querySelector(`[data-testid="${id}"]`), until: Date.now() + HOLD_MS };
    return holdStart(viewport);
  };
  // Another conversation opens at its end; the first answer of a new one gives it its id and is still fresh.
  const lastOpen = useRef(activeId);
  useEffect(() => {
    if (lastOpen.current) {
      freshAnswer.current = false;
      held.current = null;
    }
    lastOpen.current = activeId;
  }, [activeId]);
  useLayoutEffect(() => {
    const viewport = conversationViewportRef.current;
    if (!viewport) return;
    if (previousScrollHeight.current !== null) {
      viewport.scrollTop +=
        viewport.scrollHeight - previousScrollHeight.current;
      previousScrollHeight.current = null;
      return;
    }
    if (streaming) {
      glideUntil.current = Date.now() + 1500;
      freshAnswer.current = true;
      held.current = null;
    } else if (startOfLongAnswer(viewport)) return;
    // While the end is followed the browser must not hold on to a line of its own: when an answer replaces
    // what stood there, that hold moves the thread up and would read as the reader's own hand.
    viewport.style.overflowAnchor = shouldAutoFollow.current ? "none" : "";
    if (shouldAutoFollow.current) {
      follower.follow(viewport, Date.now() < glideUntil.current);
      setShowJumpToBottom(false);
    }
    setCanScrollUp(viewport.scrollTop > 72);
  }, [
    messages.length,
    messages.at(-1)?.body,
    messages.at(-1)?.blocks.length,
    streaming,
    stage,
    visibleMessages.length,
    showJumpToBottom,
  ]);

  useEffect(() => {
    const viewport = conversationViewportRef.current;
    const content = threadContentRef.current;
    if (!viewport || !content) return;
    const observer = new ResizeObserver(() => {
      holdStart(viewport);
      if (!streaming) startOfLongAnswer(viewport);
      const distanceFromBottom =
        viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop;
      if (shouldAutoFollow.current) {
        follower.follow(viewport, Date.now() < glideUntil.current);
        setShowJumpToBottom(false);
      } else {
        setShowJumpToBottom(distanceFromBottom >= 96);
      }
      setCanScrollUp(viewport.scrollTop > 72);
    });
    observer.observe(content);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [messages.length, visibleMessages.length, streaming]);

  const refreshConversationData = (conversationId: string) => {
    void queryClient.invalidateQueries({ queryKey: ["offers-awaiting"] });
    void queryClient.invalidateQueries({
      queryKey: aiQueryKeys().conversations,
    });
    void queryClient.invalidateQueries({
      queryKey: aiQueryKeys().conversation(conversationId),
    });
  };

  const syncFromServer = (conversationId?: string) => {
    setExternalCardSync((value) => value + 1);
    const target = conversationId ?? activeId;
    if (target) refreshConversationData(target);
  };

  // Another tab of this account announced a settled change: re-read, never copy its payload.
  useCardSync(user?.id, market?.id, (event) => {
    syncFromServer(event.conversationId);
  });

  // A tab that was hidden may have missed a BroadcastChannel message; returning to it re-reads.
  useEffect(() => {
    if (!user) return;
    const revalidate = () => {
      if (document.visibilityState !== "visible" || !activeId) return;
      // Integration: the identity is re-read on the same event; re-read the conversation only if
      // this tab is still the same account (a signed-out or switched tab must not ask at all).
      const expected = user.id;
      void queryClient.refetchQueries({ queryKey: ["identity"] }).then(() => {
        const current = queryClient.getQueryData<{ user: { id: string } | null }>(["identity"]);
        if (current?.user?.id === expected) syncFromServer(activeId);
      });
    };
    document.addEventListener("visibilitychange", revalidate);
    window.addEventListener("focus", revalidate);
    return () => {
      document.removeEventListener("visibilitychange", revalidate);
      window.removeEventListener("focus", revalidate);
    };
  }, [activeId, user?.id]);

  // A pending review has a server expiry. When it passes, only a re-read is requested: the
  // server shortens the card to EXPIRED; the client never extends or executes it.
  useEffect(() => {
    if (!activeId || !messages.length) return;
    const now = Date.now();
    let nextAt = Number.POSITIVE_INFINITY;
    for (const message of messages)
      for (const block of message.blocks) {
        if (block.type !== "SURFACE") continue;
        const card = (
          block.payload as {
            card?: { status?: { lifecycle?: string }; expiresAt?: string };
          }
        ).card;
        if (card?.status?.lifecycle !== "PENDING_REVIEW") continue;
        if (typeof card.expiresAt !== "string") continue;
        const at = Date.parse(card.expiresAt);
        if (Number.isFinite(at) && at > now) nextAt = Math.min(nextAt, at);
      }
    if (!Number.isFinite(nextAt)) return;
    const timer = window.setTimeout(
      () => syncFromServer(activeId),
      Math.min(nextAt - now + 1_000, 2_000_000_000),
    );
    return () => window.clearTimeout(timer);
  }, [activeId, messages]);

  const guestTurn = async (
    value: string,
    retryId?: string,
    resume?: { marketId: string; messageId: string },
    fromCard?: string,
  ) => {
    const targetMarketId = resume?.marketId ?? market?.id;
    if (!targetMarketId) {
      setError("تعذر تحديد السوق الحالي. حاول مجددًا.");
      return;
    }
    const text = value.trim();
    if (!text || streaming || sending.current) return;
    const transcript = localMessages ?? [];
    const resumeIndex = resume
      ? transcript.findIndex(
          (message) =>
            message.id === resume.messageId && message.role === "USER",
        )
      : -1;
    if (resume && resumeIndex < 0) {
      setError("تعذر استئناف الطلب الأصلي. أعد كتابته للمتابعة.");
      return;
    }
    sending.current = true;
    const epoch = requestEpoch.current;
    const now = new Date().toISOString();
    setDraft((current) => (retryId && current !== text ? current : ""));
    shouldAutoFollow.current = true;
    userScrollUntil.current = 0;
    setShowJumpToBottom(false);
    setCanScrollUp(false);
    setStreaming(true);
    setError("");
    setFailedTurn(null);
    setStage("understanding");
    const entry: AiMessage =
      resume && resumeIndex >= 0
        ? transcript[resumeIndex]
        : {
            id: retryId ?? crypto.randomUUID(),
            role: "USER",
            body: text,
            createdAt: now,
            blocks: [],
            ...(fromCard ? { fromCard } : {}),
          };
    // The answer while it is being written; the server's final one takes its place.
    const writtenId = `local-assistant-${crypto.randomUUID()}`;
    const historyMessages = resume
      ? transcript.slice(0, resumeIndex)
      : transcript;
    const requestContext = resume
      ? {
          ...(guestContext.current.query !== undefined
            ? { query: guestContext.current.query }
            : {}),
          ...(guestContext.current.searchState
            ? { searchState: guestContext.current.searchState }
            : {}),
        }
      : { ...guestContext.current };
    if (!resume)
      setLocalMessages((prior) => [
        ...(prior ?? []).filter((message) => message.id !== entry.id),
        entry,
      ]);
    try {
      const response = await sendGuestTurn({
        message: text,
        marketId: targetMarketId,
        reasoningEffort,
        history: historyMessages
          .slice(-10)
          .map((message) => ({
            actor: message.role,
            body: message.body.slice(0, 1200),
          })),
        earlierUserTopics: earlierGuestTopics(historyMessages),
        ...requestContext,
        ...(openGuestDraft(historyMessages) ? { sellDraft: openGuestDraft(historyMessages) } : {}),
      }, (body) => {
        if (epoch !== requestEpoch.current) return;
        setStage(null);
        const written: AiMessage = { id: writtenId, role: "ASSISTANT", body, createdAt: now, blocks: [] };
        setLocalMessages((prior) => {
          const current = prior ?? [];
          return current.some((message) => message.id === writtenId)
            ? current.map((message) => (message.id === writtenId ? written : message))
            : [...current, written];
        });
      });
      if (epoch !== requestEpoch.current) return;
      // «سجلني» after «أضف للسلة» opens the sign-in card for that same pending action: the
      // action stays the one resumed after sign-in, not the sign-in request itself.
      const opensAuthCard = (response.blocks ?? []).some(
        (block: AiUiBlock) => block.type === "SURFACE" && block.payload.surface === "AUTH",
      );
      const chosenListingId = (response.blocks ?? []).find((block: AiUiBlock) => block.type === "SURFACE" && block.payload.surface === "AUTH")
        ?.payload.resourceIds?.[0] as string | undefined;
      authIntent.current =
        response.requiresAuth === true && isSafeGuestHandoffText(text)
          ? {
              messageId: entry.id,
              marketId: targetMarketId,
              message: text,
              // The server names the listing a request was about («اشتري العرض 3»).
              ...(chosenListingId ?? (requestContext.resourceIds?.length === 1 ? requestContext.resourceIds[0] : undefined)
                ? { listingId: chosenListingId ?? requestContext.resourceIds![0] }
                : {}),
            }
        : opensAuthCard && authIntent.current?.marketId === targetMarketId
          ? authIntent.current
          : null;
      const responseBlocks: AiUiBlock[] = (response.blocks ?? []).map(
        (block: AiUiBlock) =>
          block.type === "SURFACE" &&
          block.payload.surface === "MARKET_SELECTOR"
            ? {
                ...block,
                payload: {
                  ...block.payload,
                  resumeMessageId: entry.id,
                },
              }
            : block,
      );
      // G5: a guest step that needs an account always shows the approved sign-in card in place,
      // under the server's own explanation of why (never a bare line, never a second card).
      if (response.requiresAuth === true && !responseBlocks.some((block) => block.type === "SURFACE"))
        responseBlocks.push({
          type: "SURFACE",
          version: 1,
          payload: { resultSetId: crypto.randomUUID(), listings: [], surface: "AUTH" },
        } as AiUiBlock);
      if (
        resume &&
        responseBlocks.some(
          (block) =>
            block.type === "SURFACE" &&
            block.payload.surface === "MARKET_SELECTOR",
        )
      ) {
        try {
          await refreshMarkets();
        } catch {
          // Keep the server's selector visible even if the catalog refresh fails.
        }
      }
      if (response.query !== undefined)
        guestContext.current = {
          query: response.query,
          resourceIds:
            responseBlocks?.[0]?.payload?.listings?.map(
              (listing: Listing) => listing.id,
            ) ?? [],
          ...(response.searchState
            ? { searchState: response.searchState }
            : {}),
        };
      // The market card, the sign-in card and a comparison answer a request about the same results:
      // those results stay the ones «العرض 3» counts in.
      else if (
        responseBlocks.some(
          (block) =>
            block.type === "SURFACE" &&
            ["MARKET_SELECTOR", "AUTH", "COMPARISON"].includes(String(block.payload.surface)),
        )
      )
        guestContext.current = requestContext;
      else guestContext.current = {};
      setLocalMessages((prior) => {
        const current = (prior ?? []).filter((message) => message.id !== writtenId);
        const withoutResumedSelector = resume
          ? current.map((message) => ({
              ...message,
              blocks: message.blocks.filter(
                (block) =>
                  !(
                    block.type === "SURFACE" &&
                    block.payload.surface === "MARKET_SELECTOR" &&
                    block.payload.resumeMessageId === entry.id
                  ),
              ),
            }))
          : current;
        return [
          ...withoutResumedSelector,
          {
            id: crypto.randomUUID(),
            role: "ASSISTANT",
            body: response.body,
            createdAt: now,
            blocks: responseBlocks,
          },
        ];
      });
    } catch (cause) {
      if (epoch !== requestEpoch.current) return;
      setLocalMessages((prior) => prior?.filter((message) => message.id !== writtenId) ?? prior);
      setError(friendlyError(cause));
      setDraft((current) => current || text);
      setFailedTurn({ text, messageId: entry.id });
    } finally {
      if (epoch === requestEpoch.current) {
        sending.current = false;
        setStreaming(false);
        setStage(null);
      }
    }
  };

  const resumeGuestMarket = useStableCallback(async (
    marketId: string,
    resumeMessageId: string,
  ) => {
    if (user) return;
    const original = (localMessages ?? []).find(
      (message) =>
        message.id === resumeMessageId && message.role === "USER",
    );
    if (!original) throw new Error("تعذر استئناف الطلب الأصلي.");
    try {
      await api("/account/market", "PATCH", { marketId });
    } catch (error) {
      try {
        await refreshMarkets();
      } catch {
        // Preserve the server's selection error for the inline card.
      }
      throw error;
    }
    const previousContext = guestContext.current;
    guestContext.current = {
      ...(previousContext.query !== undefined
        ? { query: previousContext.query }
        : {}),
      ...(previousContext.searchState
        ? { searchState: previousContext.searchState }
        : {}),
    };
    guestMarketResumeInProgress.current = true;
    try {
      loadedGuestMarket.current = marketId;
      await refresh();
      await guestTurn(original.body, original.id, {
        marketId,
        messageId: resumeMessageId,
      });
    } finally {
      guestMarketResumeInProgress.current = false;
    }
  });

  const startConversation = async (
    firstMessage?: string,
    photos: File[] = selectedPhotos,
    fromCard?: string,
  ) => {
    if (
      streaming ||
      createConversation.isPending ||
      creating.current ||
      sending.current
    )
      return;
    // The first real message ends this welcome screen: its sponsored cards never come back.
    if (firstMessage) retireWelcomeKey();
    if (!firstMessage) {
      setDraft("");
      setFailedTurn(null);
    }
    shouldAutoFollow.current = true;
    userScrollUntil.current = 0;
    setShowJumpToBottom(false);
    setCanScrollUp(false);
    if (!user) {
      if (photos.length) {
        setError(photos.some(isSearchPhoto) ? "سجّل الدخول للبحث بصورة." : "سجّل الدخول لرفع صور الإعلان.");
        return;
      }
      if (firstMessage) await guestTurn(firstMessage, undefined, undefined, fromCard);
      else {
        setLocalMessages([]);
        guestContext.current = {};
        guestHandoffId.current = crypto.randomUUID();
        authIntent.current = null;
        guestHandoffToResume.current = null;
        try {
          clearGuestHandoff();
        } catch {
          /* A fresh guest conversation still works without session storage. */
        }
      }
      setSidebarOpen(false);
      return;
    }
    guestContext.current = {};
    setError("");
    creating.current = true;
    const epoch = requestEpoch.current;
    const firstMessageId = crypto.randomUUID();
    if (firstMessage) {
      setDraft("");
      setLocalMessages([
        {
          id: firstMessageId,
          role: "USER",
          body: firstMessage.trim(),
          createdAt: new Date().toISOString(),
          blocks: [],
        },
      ]);
    }
    try {
      const conversation = await createConversation.mutateAsync();
      if (epoch !== requestEpoch.current) return;
      setActiveId(conversation.id);
      initializedId.current = conversation.id;
      setLocalMessages([]);
      setSidebarOpen(false);
      if (firstMessage)
        await sendMessage(
          conversation.id,
          firstMessage,
          [],
          firstMessageId,
          photos,
        );
    } catch (cause) {
      setError(friendlyError(cause));
      if (epoch !== requestEpoch.current) return;
      if (firstMessage) {
        setDraft((current) => current || firstMessage);
        setFailedTurn({ text: firstMessage, messageId: firstMessageId });
      }
    } finally {
      if (epoch === requestEpoch.current) creating.current = false;
    }
  };

  /**
   * A turn whose response was lost is decided by the server record, never by the browser's guess:
   * an answered turn is adopted, a delivered but unfinished turn waits for verification, and only
   * an unsent turn becomes a retry (with the same client message id, so the server cannot repeat it).
   */
  const reconcileDeliveredTurn = async (
    conversationId: string,
    text: string,
    messageId: string,
    epoch: number,
  ): Promise<boolean> => {
    try {
      const restored = normalizeDetail(
        await api(`/ai/conversations/${conversationId}`),
      );
      if (epoch !== requestEpoch.current) return true;
      const index = restored.messages.findIndex(
        (message) => message.id === messageId,
      );
      const answered = Boolean(replyForTurn(restored.messages, messageId));
      setLocalMessages(restored.messages);
      if (answered) {
        setError("");
        setFailedTurn(null);
        setVerifyingTurn(null);
        setDraft((current) => (current === text ? "" : current));
        if (user && market) publishCardSync(user.id, market.id, conversationId);
        setExternalCardSync((value) => value + 1);
        return true;
      }
      if (index >= 0) {
        setFailedTurn(null);
        if (restored.messages[index]?.turnStatus === "failed") {
          setVerifyingTurn(null);
          setError("لم يكتمل الرد المحفوظ في جاسم. لم نُعِد إرسال طلبك. راجع سجل الإجراءات قبل إرسال طلب جديد.");
          return true;
        }
        setVerifyingTurn({ text, messageId, conversationId, startedAt: Date.now() });
        setError(
          restored.messages[index]?.turnStatus === "uncertain"
            ? "نتيجة التنفيذ غير مؤكدة في سجل جاسم. لم نُعِد إرسال طلبك؛ راجع سجل الإجراءات والطلبات قبل أي محاولة جديدة."
            : "وصل طلبك إلى جاسم، لكن تأكيد الرد لم يكتمل بعد. نتحقق من السجل — لا حاجة لإعادة الإرسال.",
        );
        return true;
      }
      setVerifyingTurn(null);
      setDraft((current) => current || text);
      setFailedTurn({ text, messageId, conversationId });
      setError("لم يصل طلبك إلى جاسم. أعد المحاولة بأمان.");
      return true;
    } catch {
      return false;
    }
  };

  const verifyTurn = async () => {
    if (!verifyingTurn || sending.current || streaming) return;
    const pending = verifyingTurn;
    const handled = await reconcileDeliveredTurn(
      pending.conversationId,
      pending.text,
      pending.messageId,
      requestEpoch.current,
    );
    if (handled) return;
    setError("تعذر التحقق من السجل الآن. تحقق من النتيجة مجددًا قبل إرسال طلب آخر.");
  };

  const sendMessage = async (
    conversationId: string,
    value: string,
    prior: AiMessage[] = messages,
    retryId?: string,
    photos: File[] = selectedPhotos,
    retryImageObjectPaths?: string[],
    location?: LocationSubmission,
    fromCard?: string,
  ) => {
    const text = value.trim();
    if (!text || streaming || createConversation.isPending || sending.current || verifyingTurn?.conversationId === conversationId)
      return;
    const controller = new AbortController();
    const transport: { controller: AbortController; dispatched: boolean; stoppable: boolean; turn?: { conversationId: string; messageId: string } } = { controller, dispatched: false, stoppable: !location };
    activeStream.current = transport;
    sending.current = true;
    const epoch = requestEpoch.current;
    setError("");
    setVerifyingTurn(null);
    const now = new Date().toISOString();
    const userMessage: AiMessage = {
      id: retryId ?? crypto.randomUUID(),
      role: "USER",
      body: text,
      createdAt: now,
      blocks: [],
      ...(fromCard ? { fromCard } : {}),
    };
    const assistantId = `local-assistant-${now}`;
    const assistantMessage: AiMessage = {
      id: assistantId,
      role: "ASSISTANT",
      body: "",
      createdAt: now,
      blocks: [],
    };
    setDraft((current) => (retryId && current !== text ? current : ""));
    shouldAutoFollow.current = true;
    userScrollUntil.current = 0;
    setShowJumpToBottom(false);
    setCanScrollUp(false);
    setLocalMessages((current) => [
      ...prior.filter((message) => message.id !== userMessage.id),
      userMessage,
      assistantMessage,
    ]);
    setStreaming(true);
    setFailedTurn(null);
    setStage("understanding");
    let imageObjectPaths = retryImageObjectPaths ?? [];
    let photoPathsReady = retryImageObjectPaths !== undefined;
    try {
      if (!retryImageObjectPaths) {
        imageObjectPaths = [];
        if (photos.length) setStage("uploading");
        for (const file of photos) {
          let objectPath = uploadedPhotoPaths.current.get(file);
          if (!objectPath) {
            objectPath = await (isChatVideoFile(file) ? uploadChatVideo(file) : isSearchPhoto(file) ? uploadVisualSearchPhoto(file) : uploadListingPhoto(file));
            uploadedPhotoPaths.current.set(file, objectPath);
          }
          imageObjectPaths.push(objectPath);
        }
        photoPathsReady = true;
        setStage("understanding");
      }
      if (epoch !== requestEpoch.current || controller.signal.aborted) return;
      transport.dispatched = true;
      transport.turn = { conversationId, messageId: userMessage.id };
      // G-05: a provisional draft replaces itself; the final delta always replaces the draft.
      let lastDraftSeq = 0;
      let draftText = "";
      await sendAiConversationTurn(
        conversationId,
        text,
        (event: AiStreamEvent) => {
          if (epoch !== requestEpoch.current) return;
          if (event.type === "status") setStage(event.stage);
          if (event.type === "draft") {
            if (event.seq <= lastDraftSeq) return;
            lastDraftSeq = event.seq;
            const body = (draftText = draftText.slice(0, event.at) + event.text);
            setStage(null);
            setLocalMessages((current) =>
              (current ?? []).map((message) =>
                message.id === assistantId ? { ...message, body } : message,
              ),
            );
          }
          if (event.type === "cards")
            setLocalMessages((current) =>
              (current ?? []).map((message) =>
                message.id === assistantId ? { ...message, blocks: [event.block] } : message,
              ),
            );
          if (event.type === "delta") {
            setStage(null);
            const replaceDraft = lastDraftSeq > 0;
            setLocalMessages((current) =>
              (current ?? []).map((message) =>
                message.id === assistantId
                  ? { ...message, body: replaceDraft ? event.content : mergeStreamDelta(message.body, event.content) }
                  : message,
              ),
            );
          }
          if (event.type === "complete") {
            setLocalMessages((current) =>
              reconcileCompletedTurn(
                current ?? [],
                userMessage.id,
                assistantId,
                event.userMessage,
                event.assistantMessage,
                event.blocks,
              ),
            );
            refreshConversationData(conversationId);
            setStage(null);
            setVerifyingTurn(null);
            setModelPreference("DEFAULT");
            if (user && market)
              publishCardSync(user.id, market.id, conversationId);
            if (photos.length) {
              setSelectedPhotos([]);
              for (const file of photos)
                uploadedPhotoPaths.current.delete(file);
            }
          }
          if (event.type === "error") {
            refreshConversationData(conversationId);
            setError(
              friendlyError(new Error(event.message), "تعذر إكمال الرد الآن."),
            );
            // A closed market is not a passing failure: no resend is offered for it.
            if (event.code === "AI_MARKET_NOT_ACTIVE") {
              setLocalMessages((current) =>
                preserveInterruptedTurn(current ?? [], assistantId).messages,
              );
              return;
            }
            if (location) {
              // A location is never kept for a later resend; the user shares again explicitly.
              setLocalMessages((current) =>
                preserveInterruptedTurn(current ?? [], assistantId).messages,
              );
              return;
            }
            setDraft((current) => current || text);
            setFailedTurn({
              text,
              messageId: userMessage.id,
              conversationId,
              imageObjectPaths: photoPathsReady ? imageObjectPaths : undefined,
            });
            setLocalMessages((current) =>
              preserveInterruptedTurn(current ?? [], assistantId).messages,
            );
          }
        },
        controller.signal,
        userMessage.id,
        imageObjectPaths,
        location,
        reasoningEffort,
        modelPreference,
        // The card the user has in view when they wrote; the server checks it before using it.
        latestCardReference(prior),
        calling,
        fromCard,
      );
    } catch (cause) {
      if (epoch !== requestEpoch.current) return;
      // A lost response, or a retry the server says is already settled, is reconciled from the
      // record. The UI never claims that a possibly-executed turn failed, and never sends it again.
      const status = (cause as { status?: unknown })?.status;
      const deliveryUnknown =
        (cause as { deliveryUnknown?: unknown })?.deliveryUnknown === true ||
        status === 409;
      if (deliveryUnknown && !location) {
        const handled = await reconcileDeliveredTurn(
          conversationId,
          text,
          userMessage.id,
          epoch,
        );
        if (handled) return;
      }
      refreshConversationData(conversationId);
      setError(friendlyError(cause));
      if (location) {
        setLocalMessages((current) =>
          (current ?? []).filter((message) => message.id !== assistantId),
        );
        return;
      }
      setDraft((current) => current || text);
      setFailedTurn({
        text,
        messageId: userMessage.id,
        conversationId,
        imageObjectPaths: photoPathsReady ? imageObjectPaths : undefined,
      });
      setLocalMessages((current) =>
        (current ?? []).filter((message) => message.id !== assistantId),
      );
    } finally {
      if (activeStream.current?.controller === controller) activeStream.current = null;
      if (epoch === requestEpoch.current) {
        sending.current = false;
        setStreaming(false);
        setStage(null);
      }
    }
  };

  // G5: a cart belongs to an account. The guest's choice stays in this conversation as their own
  // words and resumes after sign-in as a review to confirm, never as an automatic add. Used by the
  // results' add button and by a smart store card's add action alike.
  const askAccountForCart = useStableCallback((listingId: string, rawTitle: string) => {
    // «أبي هذا» with this listing in focus opens the item review after sign-in (buyer-turn's
    // deictic selection), so the add waits for an explicit confirmation; an explicit «أضف …»
    // command would add at once, and signing in is not that consent.
    const title = rawTitle.slice(0, 80);
    const request = "أبي هذا";
    if (!market) {
      window.dispatchEvent(new CustomEvent("dinar:auth", { cancelable: true, detail: { mode: "REGISTER" } }));
      return;
    }
    const now = new Date().toISOString();
    const asked: AiMessage = { id: crypto.randomUUID(), role: "USER", body: request, createdAt: now, blocks: [] };
    authIntent.current = { messageId: asked.id, marketId: market.id, message: request, listingId };
    shouldAutoFollow.current = true;
    setLocalMessages((prior) => [
      ...(prior ?? []),
      asked,
      {
        id: crypto.randomUUID(),
        role: "ASSISTANT",
        body: `السلة مرتبطة بحسابك. أنشئ حسابك المجاني أو سجّل دخولك من البطاقة أدناه لإضافة «${title}»؛ تبقى محادثتك هنا، وبعد الدخول تراجع الإضافة قبل تنفيذها.`,
        createdAt: now,
        blocks: [{ type: "SURFACE", version: 1, payload: { resultSetId: crypto.randomUUID(), listings: [], surface: "AUTH", authMode: "REGISTER" } } as AiUiBlock],
      },
    ]);
  });
  useEffect(() => {
    const onGuestAdd = (event: Event) => {
      const detail = (event as CustomEvent<{ listingId?: string; title?: string }>).detail;
      if (user || !detail?.listingId) return;
      event.preventDefault();
      askAccountForCart(detail.listingId, detail.title ?? "هذا العرض");
    };
    window.addEventListener("dinar:guest-add", onGuestAdd);
    return () => window.removeEventListener("dinar:guest-add", onGuestAdd);
  }, [user?.id, askAccountForCart]);

  const addListing = useStableCallback(
    async (listing: Listing, resultSetId: string) => {
      if (sending.current || streaming || verifyingActiveTurn) return false;
      if (!user) {
        askAccountForCart(listing.id, String(listing.title ?? "هذا العرض"));
        return false;
      }
      if (!activeId) {
        setError("ابدأ محادثة محفوظة ثم أعد البحث لإضافة العرض إلى السلة.");
        return false;
      }
      sending.current = true;
      const epoch = requestEpoch.current;
      setAddingListingId(listing.id);
      setError("");
      try {
        const assistantMessage = await addAiListingToCartAction(activeId, {
          resultSetId,
          resourceId: listing.id,
        });
        if (epoch !== requestEpoch.current) return false;
        const alreadyConfirmed =
          confirmedReceipts.current.has(assistantMessage.id) ||
          (messages ?? []).some((message) => message.id === assistantMessage.id);
        if (!alreadyConfirmed) {
          confirmedReceipts.current.add(assistantMessage.id);
          setLocalMessages((current) => [
            ...(current ?? messages),
            assistantMessage,
          ]);
        }
        await refreshCartFromServer();
        if (!alreadyConfirmed) setCartNotice(`أُضيف «${listing.title}» إلى السلة.`);
        refreshConversationData(activeId);
        if (user && market) publishCardSync(user.id, market.id, activeId);
        return !alreadyConfirmed;
      } catch (cause) {
        if (epoch !== requestEpoch.current) return false;
        setError(friendlyError(cause));
        return false;
      } finally {
        if (epoch === requestEpoch.current) {
          sending.current = false;
          setAddingListingId(undefined);
        }
      }
    },
  );

  /** PDF-to-Product-Catalog: the server reads the PDF and writes the review card into this conversation. */
  const submitCatalogPdf = async (file: File) => {
    if (streaming || createConversation.isPending || sending.current) return;
    sending.current = true;
    setError("");
    // Visible from the press until the card arrives (reading can take seconds; review RV journey).
    setPdfUploading(file.name);
    try {
      let conversationId = activeId;
      if (!conversationId) {
        const conversation = await createConversation.mutateAsync();
        conversationId = conversation.id;
        setActiveId(conversation.id);
      }
      await uploadCatalogPdf(file, conversationId);
      setSelectedPhotos([]);
      // The server wrote the merchant's message, the reply and the card: drop the local copy so the
      // conversation is re-read from the server (no local message is invented for the upload).
      initializedId.current = undefined;
      setLocalMessages(null);
      refreshConversationData(conversationId);
    } catch (cause) {
      setError(friendlyError(cause, "تعذر قراءة الملف الآن."));
    } finally {
      sending.current = false;
      setPdfUploading("");
    }
  };

  /**
   * «جاسم يقرأ PDF»: the server reads the file (no model) into this conversation; a question typed
   * with it is then sent as an ordinary turn, which carries the file's matching passages.
   */
  const submitDocumentPdf = async (file: File, question: string) => {
    if (streaming || createConversation.isPending || sending.current) return;
    sending.current = true;
    setError("");
    setPdfUploading(file.name);
    let conversationId = activeId;
    let written: AiMessage[] | undefined;
    try {
      if (!conversationId) {
        const conversation = await createConversation.mutateAsync();
        conversationId = conversation.id;
        setActiveId(conversation.id);
      }
      const result = await uploadDocumentPdf(file, conversationId, question);
      setSelectedPhotos([]);
      if (result.mode === "CATALOG") {
        setDraft("");
        initializedId.current = undefined;
        setLocalMessages(null);
        refreshConversationData(conversationId);
        return;
      }
      written = result.messages;
    } catch (cause) {
      setError(friendlyError(cause, "تعذر قراءة الملف الآن."));
      return;
    } finally {
      sending.current = false;
      setPdfUploading("");
    }
    if (question && conversationId) {
      await sendMessage(conversationId, question, [...messages, ...(written ?? [])], undefined, []);
      return;
    }
    setDraft("");
    initializedId.current = undefined;
    setLocalMessages(null);
    if (conversationId) refreshConversationData(conversationId);
  };

  const submit = async () => {
    // «نعم» to the one price a card is asking about pays it there; it is not a chat message.
    if (activeId && !selectedPhotos.length && answerPayment(draft)) {
      setDraft("");
      return;
    }
    const sheet = selectedPhotos.find((file) => isPriceSheet(file) || isPhotoZip(file));
    if (sheet) {
      await submitCatalogPdf(sheet);
      return;
    }
    const pdf = selectedPhotos.find(isCatalogPdf);
    if (pdf) {
      await (pdfReadOn ? submitDocumentPdf(pdf, draft.trim()) : submitCatalogPdf(pdf));
      return;
    }
    // Photos alone, while a price file is under review here, are its products' photos.
    if (sheetPhotosOn && selectedPhotos.length && !draft.trim() && !openDraftMessageId && selectedPhotos.every((file) => file.type.startsWith("image/") && !isSearchPhoto(file))) {
      const importId = lastCatalogImport(messages);
      if (importId && offerPhotosToCard(importId, selectedPhotos)) {
        setSelectedPhotos([]);
        return;
      }
    }
    // One brain: an attached picture is not assumed to be a product for sale. It is a listing photo
    // only for an open draft or an explicit sale request; otherwise the brain reads it like any image.
    const listingPhotos = Boolean(openDraftMessageId) || saleRequested(draft);
    const images = selectedPhotos.filter((file) => !isChatVideoFile(file) && !isSearchPhoto(file));
    if (!listingPhotos && images.length === 1 && images.length === selectedPhotos.length) markSearchPhoto(images[0]!);
    const value =
      draft.trim() ||
      (selectedPhotos.some(isChatVideoFile)
        ? "أرفقت فيديو"
        : images.length && !listingPhotos
          ? (images.length === 1 ? NEUTRAL_PHOTO_MESSAGE : NEUTRAL_PHOTOS_MESSAGE)
          : selectedPhotos.some(isSearchPhoto) ? DEFAULT_PHOTO_SEARCH_MESSAGE : selectedPhotos.length ? "أريد انشر إعلان" : "");
    if (!value || streaming || createConversation.isPending || sending.current)
      return;
    if (!activeId) {
      await startConversation(value, selectedPhotos);
      return;
    }
    await sendMessage(activeId, value, messages, undefined, selectedPhotos);
  };

  /**
   * A surface button sends the same conversational command the user could type.
   * Stable identity keeps memoized message bubbles from re-rendering on every update.
   */
  const quickReplyState = useRef({
    activeId,
    streaming,
    messages,
    sendMessage,
    startConversation,
    creating: createConversation.isPending,
  });
  quickReplyState.current = {
    activeId,
    streaming,
    messages,
    sendMessage,
    startConversation,
    creating: createConversation.isPending,
  };
  const sendQuickReply = useCallback(
    (text: string, location?: LocationSubmission, fromCard?: string) => {
      const current = quickReplyState.current;
      if (current.streaming || current.creating || sending.current) return;
      if (!current.activeId) {
        // Guest choices follow the same preview path as typing. Location submissions
        // still require an authenticated conversation and its server-owned request.
        if (!location) void current.startConversation(text, undefined, fromCard);
        return;
      }
      // Quick replies keep the existing photo behaviour; a location turn never carries photos.
      void current.sendMessage(
        current.activeId,
        text,
        current.messages,
        undefined,
        location ? [] : undefined,
        undefined,
        location,
        fromCard,
      );
    },
    [],
  );

  // A card further up the conversation, or its details: the request names its own listing, never a number
  // that now counts in newer results. A visitor's goes with that listing alone, and the numbering stays.
  useEffect(() => {
    const act = (event: Event) => {
      const { action, listingId, title } = (event as CustomEvent<ListingRequest>).detail;
      event.preventDefault();
      const current = quickReplyState.current;
      if (user || current.activeId) return sendQuickReply(`قدّم عرض سعر على «${title}»`); // buying opens the order card in place
      if (current.streaming || current.creating || sending.current) return;
      const numbered = guestContext.current;
      guestContext.current = { resourceIds: [listingId] };
      void current.startConversation(action === "OFFER" ? "قدّم عرض سعر" : "أشتري هذا").finally(() => { guestContext.current = numbered; });
    };
    window.addEventListener(LISTING_REQUEST, act);
    return () => window.removeEventListener(LISTING_REQUEST, act);
  }, [user?.id, sendQuickReply]);

  const retryTurn = async () => {
    if (!failedTurn || sending.current || streaming || !online) return;
    const failed = failedTurn;
    const epoch = requestEpoch.current;
    if (!failed.conversationId) {
      if (user) await startConversation(failed.text, selectedPhotos);
      else await guestTurn(failed.text, failed.messageId);
      return;
    }
    try {
      const restored = normalizeDetail(
        await api(`/ai/conversations/${failed.conversationId}`),
      );
      if (epoch !== requestEpoch.current) return;
      const index = restored.messages.findIndex(
        (message) => message.id === failed.messageId,
      );
      setLocalMessages(restored.messages);
      if (
        index >= 0 &&
        restored.messages
          .slice(index + 1)
          .some((message) => message.role === "ASSISTANT")
      ) {
        setError("");
        setFailedTurn(null);
        setDraft((current) => (current === failed.text ? "" : current));
        return;
      }
      await sendMessage(
        failed.conversationId,
        failed.text,
        restored.messages,
        failed.messageId,
        selectedPhotos,
        failed.imageObjectPaths,
      );
    } catch (cause) {
      setError(friendlyError(cause));
    }
  };

  const editOwnMessage = useStableCallback(async (messageId: string, body: string) => {
    if (!user || !activeId || streaming || sending.current) return;
    const edited = messages.find((message) => message.id === messageId);
    if (!edited || edited.role !== "USER") throw new Error("هذه ليست رسالتك.");
    const branch = await copyConversation.mutateAsync(activeId, messageId);
    initializedId.current = branch.id;
    shouldAutoFollow.current = true;
    setActiveId(branch.id);
    setLocalMessages(branch.messages);
    setVisibleMessageCount(40);
    setSidebarOpen(false);
    await sendMessage(branch.id, body, branch.messages, undefined, []);
  });

  const loadOlderMessages = () => {
    const viewport = conversationViewportRef.current;
    if (!viewport || !hasOlderMessages) return;
    previousScrollHeight.current = viewport.scrollHeight;
    setVisibleMessageCount((count) => count + 40);
  };

  const confirmDeleteConversation = async () => {
    const target = conversationToDelete;
    if (!target) return;
    setDeleteConversationError("");
    try {
      await deleteConversation.mutateAsync(target.id, () => {
        if (activeId !== target.id) return;
        initializedId.current = undefined;
        shouldAutoFollow.current = true;
        setActiveId(undefined);
        setLocalMessages(null);
        setVisibleMessageCount(40);
        setShowJumpToBottom(false);
        try {
          if (historyScope && localStorage.getItem(historyScope) === target.id)
            localStorage.removeItem(historyScope);
        } catch {
          /* The server already forgot the conversation. */
        }
      });
      setConversationToDelete(null);
    } catch (cause) {
      setDeleteConversationError(friendlyError(cause));
    }
  };

  const jumpToTopOrMessageStart = () => {
    const viewport = conversationViewportRef.current;
    if (!viewport) return;
    held.current = null;
    shouldAutoFollow.current = false;
    follower.stop();
    userScrollUntil.current = Date.now() + 3000;
    const assistantEls = viewport.querySelectorAll<HTMLElement>('[data-testid^="message-assistant-"]');
    const latestAssistant = assistantEls.length ? assistantEls[assistantEls.length - 1] : null;
    const viewportRect = viewport.getBoundingClientRect();
    let targetTop = 0;
    if (latestAssistant) {
      const latestTopInScroll =
        viewport.scrollTop + (latestAssistant.getBoundingClientRect().top - viewportRect.top) - 16;
      if (latestTopInScroll > 24 && viewport.scrollTop > latestTopInScroll + 32) {
        targetTop = Math.max(0, latestTopInScroll);
      }
    }
    viewport.scrollTo({
      top: targetTop,
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "auto"
        : "smooth",
    });
  };

  const jumpToLatest = () => {
    const viewport = conversationViewportRef.current;
    if (!viewport) return;
    held.current = null;
    shouldAutoFollow.current = true;
    userScrollUntil.current = 0;
    setShowJumpToBottom(false);
    setCanScrollUp(false);
    follower.follow(viewport, true);
  };

  const handleConversationScroll = (event: UIEvent<HTMLDivElement>) => {
    const viewport = event.currentTarget;
    if (held.current && Date.now() < held.current.until) {
      setCanScrollUp(viewport.scrollTop > 72);
      return;
    }
    const current = {
      top: viewport.scrollTop,
      height: viewport.scrollHeight,
      client: viewport.clientHeight,
    };
    const previous = lastScrollGeometry.current;
    lastScrollGeometry.current = current;
    const decision = evaluateConversationScroll({
      previous,
      current,
      wasAutoFollowing: shouldAutoFollow.current,
      userScrolledRecently: Date.now() < userScrollUntil.current,
    });
    shouldAutoFollow.current = decision.autoFollow;
    viewport.style.overflowAnchor = decision.autoFollow ? "none" : "";
    if (!decision.autoFollow) follower.stop();
    setShowJumpToBottom(decision.showJumpToLatest);
    setCanScrollUp(current.top > 72);
  };

  const latestResultMessageId = [...messages]
    .reverse()
    .find((item) =>
      item.blocks.some((block) => block.type === "LISTING_RESULTS"),
    )?.id;
  const latestWorkflowMessageId = [...messages]
    .reverse()
    .find((item) => item.blocks.some((block) => block.type === "SURFACE"))?.id;
  // B1: an open listing draft stays workable after side questions, as the server resumes it
  // (resumableDraftPayload): the newest SELL card, unless published, cancelled or replaced.
  const latestSellMessage = [...messages]
    .reverse()
    .find((item) => item.blocks.some((block) => block.type === "SURFACE" && block.payload.surface === "SELL"));
  const openDraftMessageId = latestSellMessage?.blocks.some(
    (block) =>
      block.type === "SURFACE" &&
      block.payload.surface === "SELL" &&
      Boolean(block.payload.draft) &&
      !["published", "choose_draft", "cancelled"].includes(String(block.payload.draftStep ?? "")),
  )
    ? latestSellMessage.id
    : undefined;
  // A review still awaiting confirmation stays workable after a side question. The server marks a
  // review the conversation has moved past as EXPIRED (pendingActionLapsed), so PENDING here is
  // exactly what can still be confirmed.
  // The newest review, when it expired, can be asked for again with the words it answered.
  const newestReviewIndex = messages.findLastIndex((item) =>
    item.blocks.some((block) => block.type === "SURFACE" && Boolean(block.payload.purchaseReview)),
  );
  const newestReview = newestReviewIndex >= 0 ? messages[newestReviewIndex] : undefined;
  const reopenRequest =
    newestReview &&
    newestReview.blocks.some(
      (block) => block.type === "SURFACE" && (block.payload.purchaseReview as { status?: unknown } | undefined)?.status === "EXPIRED",
    )
      ? (newestReview.replyToMessageId
          ? messages.find((item) => item.id === newestReview.replyToMessageId && item.role === "USER")
          : messages.slice(0, newestReviewIndex).findLast((item) => item.role === "USER")
        )?.body.trim() || undefined
      : undefined;
  const openReviewMessageId = [...messages]
    .reverse()
    .find((item) =>
      item.blocks.some(
        (block) =>
          block.type === "SURFACE" &&
          (block.payload.purchaseReview as { status?: unknown } | undefined)?.status === "PENDING",
      ),
    )?.id;
  // The same for a price offer: its newest card keeps its buttons after a side question, and once the
  // server marks it EXPIRED it offers the review again. A card confirmed or cancelled is only history.
  const newestNegotiation = messages.findLast((item) =>
    item.blocks.some((block) => block.type === "SURFACE" && Boolean(block.payload.negotiation)),
  );
  const openOfferMessageId = newestNegotiation?.blocks.some((block) => {
    const review = block.type === "SURFACE" ? (block.payload.negotiation as { view?: unknown; status?: unknown } | undefined) : undefined;
    return review?.view === "REVIEW" && (review.status === "PENDING" || review.status === "EXPIRED");
  })
    ? newestNegotiation.id
    : undefined;
  const latestContextBlock = [...messages]
    .reverse()
    .flatMap((message) => [...message.blocks].reverse())
    .find(
      (block) =>
        // The sign-in card asks something about the results on screen; it does not replace them.
        block.type === "LISTING_RESULTS" || (block.type === "SURFACE" && block.payload.surface !== "AUTH"),
    );
  const currentSearchState =
    latestContextBlock?.type === "LISTING_RESULTS"
      ? latestContextBlock.payload.searchState
      : undefined;
  const searchContext =
    currentSearchState &&
    (currentSearchState.search.trim() ||
      currentSearchState.categoryId ||
      currentSearchState.filters.length ||
      currentSearchState.sort)
      ? currentSearchState
      : undefined;
  useEffect(() => {
    if (!searchContext) setContextDrawerOpen(false);
  }, [searchContext]);
  const editSearchContext = () => {
    setDraft((current) => (current.trim() ? current : "عدّل البحث: "));
    setContextDrawerOpen(false);
    window.requestAnimationFrame(() =>
      document
        .querySelector<HTMLTextAreaElement>(
          '[data-testid="input-ai-composer"]',
        )
        ?.focus(),
    );
  };

  const contextListings: Listing[] =
    latestContextBlock?.type === "LISTING_RESULTS"
      ? ((latestContextBlock.payload.listings ?? []) as Listing[])
      : [];
  const contextHero = contextListings.find((listing) => listing.imageUrl);
  // The panel title is the buyer's own query: free text, else the named values they asked for.
  const contextTitle =
    searchContext?.search.trim() ||
    searchContext?.filters
      .filter((filter) => typeof filter.value === "string" && (filter.operator === "eq" || filter.operator === "contains") && !/city|area|location|condition/i.test(filter.field))
      .slice(0, 2)
      .map((filter) => filter.value)
      .join(" ") ||
    "سياق البحث";
  // Navigation entries are real conversation commands: an empty chat takes the command,
  // otherwise it opens a fresh conversation. Pending photos never ride along.
  // The cart link navigates through /cart, which remounts this page: the unsent draft is kept in
  // this tab's sessionStorage for that one navigation and taken back by the read command.
  const stashDraft = () => {
    try { if (draft.trim()) sessionStorage.setItem(UNSENT_DRAFT_KEY, draft.slice(0, 4000)); } catch { /* storage unavailable */ }
  };
  // A read command (cart, orders, listings) opens its surface without discarding what the user was
  // typing: the unsent draft is put back once the command's conversation has started.
  // An answer card's choice is sent as the user's next message in the open conversation.
  useEffect(() => {
    const onCompose = (event: Event) => {
      const text = String((event as CustomEvent).detail ?? "").trim().slice(0, 1_800);
      if (!text) return;
      if (activeId) void sendMessage(activeId, text);
      else void startConversation(text, []);
    };
    window.addEventListener(COMPOSE_EVENT, onCompose);
    return () => window.removeEventListener(COMPOSE_EVENT, onCompose);
  });
  const runCommand = (value: string, fresh = false) => {
    setSidebarOpen(false);
    const unsent = draft || takeStashedDraft();
    const restore = () => { if (unsent.trim()) setDraft((current) => current || unsent); };
    // Owner rule: stay in the open conversation; never open a new one for a called-up surface.
    if (!fresh && commandTarget({ activeId, loadFailed: detail.isError }) === "CURRENT") void sendMessage(activeId!, value).finally(restore);
    else void startConversation(value, []).finally(restore);
  };
  const openAdProduct = useStableCallback((id: string, label: string) => {
    setSidebarOpen(false);
    shouldAutoFollow.current = false;
    follower.stop();
    setAdProduct({ id, label });
  });
  // It belongs to the conversation it was opened in, and to the newest thing on screen.
  useEffect(() => setAdProduct(undefined), [activeId, market?.id, messages.length]);
  const adProductCard = adProduct && (
    <Suspense fallback={<Skeleton className="h-40 w-full rounded-2xl" />}>
      <SponsoredProduct key={adProduct.id} listingId={adProduct.id} label={adProduct.label} onClose={() => setAdProduct(undefined)} />
    </Suspense>
  );
  // «هل استلمت طلبك؟» and every other order notice name their order: it opens at once, and no message is sent.
  const [openedOrder, setOpenedOrder] = useState("");
  // «طلب توصيل جديد» opens the driver's deliveries the same way.
  const [deliveriesOpen, setDeliveriesOpen] = useState(false);
  const noticeSlot = user && (
    <NoticeSlot all={allNotices} onAll={setAllNotices} also={updateLines} onCount={setNotices}>
      <OfferStrip onOpen={runCommand} busy={streaming || !online} />
      {directOrders && <><NewOrderStrip onOpen={runCommand} busy={streaming || !online} /><DeliveryJobs open={deliveriesOpen} onOpenChange={setDeliveriesOpen} /></>}
      <DemandAlertStrip onOpen={runCommand} busy={streaming || !online} />
    </NoticeSlot>
  );
  const bird = (home: boolean) => (
    // At home the banner is seen first; a round chosen before signing in opens at once.
    <BirdTurn ready={!user || birdResumeWaiting() || !notices} after={home && topAd !== "NONE" ? 15_000 : user && !birdResumeWaiting() ? 1_200 : 0}>
      {user ? <JassimBirdStrip /> : <JassimBirdGuestStrip />}
    </BirdTurn>
  );
  // An update opened while the conversation is already on screen arrives as an event: the page does not load again.
  const [surfaceRequest, setSurfaceRequest] = useState(0);
  useEffect(() => {
    const onRequest = () => { ordersEntryHandled.current = false; setSurfaceRequest((n) => n + 1); };
    window.addEventListener("dinar:open-surface", onRequest);
    return () => window.removeEventListener("dinar:open-surface", onRequest);
  }, []);
  useEffect(() => {
    if (ordersEntryHandled.current || accountLoading || identityVerifying || !market || detail.isLoading)
      return;
    const params = new URLSearchParams(window.location.search);
    // These links request existing read-only surfaces through the same runtime as the sidebar.
    // A URL cannot supply an arbitrary command or execute a commercial action.
    const readCommands = new Map([
      ["cart", "اعرض السلة"],
      ["listings", "اعرض إعلاناتي"],
      ["sales", "جاسم، أعطني إحصائيات مبيعاتي"],
      ["dues", "اعرض مستحقاتي"],
      ["deals", "اعرض صندوق الصفقات"],
      ["offers", "شو في جديد عندي؟"],
      ["orders", "طلباتي"],
    ]);
    const surface = params.get("openSurface") ?? "";
    const inquiryId = params.get("inquiryId")?.trim() ?? "";
    const orderId = params.get("orderId")?.trim() ?? "";
    if (user && surface === "orders" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(orderId)) {
      ordersEntryHandled.current = true;
      window.history.replaceState(null, "", window.location.pathname);
      setOpenedOrder(orderId);
      return;
    }
    if (user && surface === "deliveries") {
      ordersEntryHandled.current = true;
      window.history.replaceState(null, "", window.location.pathname);
      setDeliveriesOpen(true);
      void queryClient.invalidateQueries({ queryKey: ["delivery-jobs"] });
      return;
    }
    const command = params.get("openOrders") === "1"
      ? "طلباتي"
      : surface === "deals" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(inquiryId)
        ? `افتح الصفقة ${inquiryId.toLowerCase()}`
        : readCommands.get(surface);
    if (!command) return;
    ordersEntryHandled.current = true;
    if (params.has("openSurface")) window.history.replaceState(null, "", window.location.pathname);
    runCommand(command);
  }, [accountLoading, identityVerifying, market?.id, detail.isLoading, runCommand, surfaceRequest]);
  useEffect(() => {
    if (sellEntryHandled.current || accountLoading || !market || detail.isLoading)
      return;
    if (new URLSearchParams(window.location.search).get("sell") !== "1")
      return;
    sellEntryHandled.current = true;
    setDraft((current) => current || "أريد أن أبيع ");
    window.history.replaceState(null, "", window.location.pathname);
  }, [accountLoading, market?.id, detail.isLoading]);
  // A page outside the chat (e.g. a negotiable listing) may pre-type a request; it is only a
  // draft in the composer and is never sent without the user.
  useEffect(() => {
    if (askEntryHandled.current || accountLoading || !market || detail.isLoading)
      return;
    const ask = new URLSearchParams(window.location.search).get("ask")?.trim();
    if (!ask) return;
    askEntryHandled.current = true;
    setDraft((current) => current || ask.slice(0, 200));
    window.history.replaceState(null, "", window.location.pathname);
  }, [accountLoading, market?.id, detail.isLoading]);
  // Business shortcuts are ordinary conversation commands, shown to signed-in users only.
  const navItems: {
    label: string;
    icon: LucideIcon;
    testId: string;
    onSelect: () => void;
  }[] = user
    ? [
        {
          label: "إعلاناتي",
          icon: LayoutGrid,
          testId: "nav-my-listings",
          onSelect: () => runCommand("اعرض إعلاناتي"),
        },
        // G-16: orders exist only in CHECKOUT mode or with direct orders.
        ...(checkoutEnabled || directOrders
          ? [{
              label: "طلباتي",
              icon: ShoppingBag,
              testId: "nav-my-orders",
              onSelect: () => runCommand("طلباتي"),
            }]
          : []),
        {
          label: "متجري",
          icon: Store,
          testId: "nav-my-store",
          onSelect: () => runCommand("متجري"),
        },
        ...(birdOnRequest
          ? [{
              label: "العب واربح",
              icon: Gift,
              testId: "nav-jassim-bird",
              // Playing is its own conversation: it does not land in the middle of a purchase.
              onSelect: () => runCommand("شو أقدر أعمل مع جاسم الطائر؟", true),
            }]
          : []),
      ]
    : [];
  const openConversationSearch = () => {
    focusConversationSearchOnOpen.current = true;
    setSidebarCollapsed(false);
    setHistorySearchOpen(true);
    if (window.matchMedia("(max-width: 1023px)").matches) setSidebarOpen(true);
    window.requestAnimationFrame(() => conversationSearchRef.current?.focus());
  };
  // A starter that needs the user's own words fills the composer; nothing is sent.
  const composeStarter = useStableCallback((prefill: string) => {
    setDraft(prefill);
    window.requestAnimationFrame(() => {
      const composer = document.querySelector<HTMLTextAreaElement>('[data-testid="input-ai-composer"]');
      if (!composer) return;
      composer.focus();
      composer.setSelectionRange(prefill.length, prefill.length);
    });
  });
  const handleWelcomeStarter = useStableCallback((value: string) => {
    void import("@/features/ai/ConversationContent");
    if (activeId) void sendMessage(activeId, value);
    else void startConversation(value);
  });
  const handleWelcomeImage = useStableCallback(() => {
    // Neutral: an attachment is not assumed to be a product; the brain reads the request (one brain).
    setDraft("");
    document.querySelector<HTMLButtonElement>('[data-testid="button-ai-attachment-info"]')?.click();
  });
  const handleSelectConversationId = useStableCallback((id: string) => {
    if (streaming) return;
    void import("@/features/ai/ConversationContent");
    shouldAutoFollow.current = true;
    setShowJumpToBottom(false);
    setActiveId(id);
    setSidebarOpen(false);
  });
  const handleCopyConversationId = useStableCallback(async (id: string) => {
    if (streaming) return;
    const copy = await copyConversation.mutateAsync(id);
    initializedId.current = copy.id;
    setActiveId(copy.id);
    setLocalMessages(copy.messages);
    setVisibleMessageCount(40);
    setSidebarOpen(false);
  });
  const handleRenameConversationId = useStableCallback((id: string, title: string) =>
    renameConversation.mutateAsync(id, title),
  );
  const handleDeleteConversationItem = useStableCallback((item: { id: string; title: string }) => {
    setDeleteConversationError("");
    setConversationToDelete(item);
  });
  // «احذف هذه المحادثة» in the conversation opens the same confirmation dialog as the history menu.
  useEffect(() => {
    const onDelete = (event: Event) => {
      const id = (event as CustomEvent<{ id?: string }>).detail?.id;
      if (!id || id !== activeConversation?.id) return;
      handleDeleteConversationItem({ id, title: activeConversation.title || "هذه المحادثة" });
    };
    window.addEventListener("dinar:delete-conversation", onDelete);
    return () => window.removeEventListener("dinar:delete-conversation", onDelete);
  }, [activeConversation?.id, activeConversation?.title, handleDeleteConversationItem]);
  const handleUsePremiumTrial = useStableCallback(() => {
    setModelPreference("PREMIUM_TRIAL");
  });
  const handleOpenUsageInChat = useStableCallback(() => {
    setSidebarOpen(false);
    runCommand("كم استهلكت؟");
  });
  const contextBody = searchContext && (
    <>
      <div className="ai-context-hero">
        {contextHero && (
          <SmartImage src={contextHero.imageUrl} alt="" className="ai-context-hero-image" />
        )}
        <div className="ai-context-hero-copy">
          <span className="ai-context-kicker">
            <SlidersHorizontal size={14} aria-hidden /> نتائج البحث
            {contextListings.length > 0 && <span className="num"> · {contextListings.length}</span>}
          </span>
          <h2>{contextTitle}</h2>
        </div>
      </div>
      <Suspense fallback={null}>
        <SearchRefinements state={searchContext} variant="panel" />
      </Suspense>
      <button
        type="button"
        className="ai-context-edit-search"
        data-testid="button-edit-search-context"
        onClick={editSearchContext}
      >
        <SlidersHorizontal size={17} aria-hidden />
        تعديل البحث
      </button>
      {contextListings.length > 0 && (
        <section className="ai-context-card" aria-label="نصائح من جاسم">
          <h3>
            <span className="ai-context-card-icon is-gold" aria-hidden><Lightbulb size={18} /></span>
            نصائح من جاسم
          </h3>
          <p>رأي مبني على نتائج هذا البحث داخل جاسم فقط، مع ذكر ما لا نعرفه.</p>
          <button type="button" className="ai-context-link" disabled={streaming} onClick={() => sendQuickReply("شو تنصحني؟")} data-testid="button-context-advice">
            اطلب نصيحة جاسم
            <ChevronLeft size={16} aria-hidden />
          </button>
        </section>
      )}
      {contextListings.length > 0 && (
        <section className="ai-context-card" aria-label="إجراءات سريعة">
          <h3>إجراءات سريعة</h3>
          <div className="ai-context-actions">
            {contextListings.length > 1 && (
              <button type="button" disabled={streaming} onClick={() => sendQuickReply("قارن الأول والثاني")} data-testid="button-context-compare">
                <GitCompareArrows size={17} aria-hidden />
                قارن أول نتيجتين
              </button>
            )}
            <button type="button" disabled={streaming} onClick={() => sendQuickReply("الأول")} data-testid="button-context-first">
              <LayoutGrid size={17} aria-hidden />
              تفاصيل النتيجة الأولى
            </button>
          </div>
        </section>
      )}
    </>
  );

  const startConversationRef = useRef(startConversation);
  startConversationRef.current = startConversation;
  const sendMessageRef = useRef(sendMessage);
  sendMessageRef.current = sendMessage;

  useEffect(() => {
    const handoff = guestHandoffToResume.current;
    if (
      accountLoading ||
      !user ||
      !market ||
      !handoff ||
      guestHandoffInProgress.current ||
      streaming ||
      createConversation.isPending ||
      guestHandoffFailed
    )
      return;
    if (handoff.marketId !== market.id) {
      setError("تغيّر السوق؛ لم أنقل المحادثة السابقة.");
      return;
    }
    if (handoff.targetUserId !== user.id) {
      setError("المحادثة محفوظة للحساب الذي بدأها؛ سجّل الدخول إليه لنقلها.");
      return;
    }

    guestHandoffInProgress.current = true;
    const epoch = requestEpoch.current;
    void (async () => {
      try {
        const moved = guestHandoffMessages(handoff.messages, handoff.authIntent?.messageId);
        const cards = guestHandoffCards(handoff.messages, moved.map((message) => message.id));
        const result = await createAiGuestHandoff({
          handoffId: handoff.handoffId,
          userId: handoff.targetUserId,
          marketId: handoff.marketId,
          messages: moved,
          ...(cards.length ? { cards } : {}),
          ...(openGuestDraft(handoff.messages) ? { draft: openGuestDraft(handoff.messages) } : {}),
          ...(handoff.authIntent
            ? {
                continuation: {
                  messageId: handoff.authIntent.messageId,
                  body: handoff.authIntent.message,
                  ...(handoff.authIntent.listingId ? { listingId: handoff.authIntent.listingId } : {}),
                },
              }
            : {}),
        });
        if (epoch !== requestEpoch.current) return;

        migrateCardContinuityScope(`guest:${handoff.handoffId}`, result.id);
        setActiveId(result.id);
        setLocalMessages(null);
        setError("");
        setGuestHandoffFailed(false);
        guestContext.current = {};
        authIntent.current = null;
        refreshConversationData(result.id);

        if (
          handoff.authIntent &&
          (result.continuationStatus === "NOT_STARTED" ||
            result.continuationStatus === "FAILED")
        ) {
          await sendMessageRef.current(
            result.id,
            handoff.authIntent.message,
            result.messages,
            handoff.authIntent.messageId,
            [],
          );
        }
        if (epoch !== requestEpoch.current) return;

        try {
          clearGuestHandoff();
        } catch {
          /* The authenticated conversation is already safely stored. */
        }
        guestHandoffToResume.current = null;
        guestHandoffId.current = undefined;
        authIntent.current = null;
      } catch (cause) {
        if (epoch !== requestEpoch.current) return;
        setError(friendlyError(cause));
        if (isFinalHandoffRejection(cause)) {
          // The server refused this handoff id for good: keep the refusal visible, but do not
          // offer it again or resend it after a reload.
          clearGuestHandoff();
          guestHandoffToResume.current = null;
          guestHandoffId.current = undefined;
        } else setGuestHandoffFailed(true);
      } finally {
        guestHandoffInProgress.current = false;
      }
    })();
  }, [
    user?.id,
    market?.id,
    accountLoading,
    activeId,
    streaming,
    createConversation.isPending,
    guestHandoffFailed,
    guestHandoffRetry,
  ]);

  // Dialogs and popovers render in portals under <body>; while the dark workspace is
  // mounted they take its palette instead of the light admin one.
  useEffect(() => {
    document.body.classList.add("dinar-dark-portals");
    return () => document.body.classList.remove("dinar-dark-portals");
  }, []);

  useEffect(() => {
    const newChat = () => {
      void startConversationRef.current();
    };
    // Ctrl/⌘ + Shift + O starts a new conversation, as in other chat assistants.
    const shortcut = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "o") {
        event.preventDefault();
        newChat();
      }
    };
    window.addEventListener("dinar:new-conversation", newChat);
    window.addEventListener("keydown", shortcut);
    return () => {
      window.removeEventListener("dinar:new-conversation", newChat);
      window.removeEventListener("keydown", shortcut);
    };
  }, []);

  // «إرسال» pressed before the page knows the account and the market used to be lost without a word.
  // It now waits for them, and sends only what was written when it was pressed.
  const pageReady = !accountLoading && !identityVerifying && Boolean(market);
  const [sendWhenReady, setSendWhenReady] = useState<string | null>(null);
  const handleComposerSubmit = useStableCallback(() => {
    if (pageReady) void submit();
    else setSendWhenReady(draft);
  });
  useEffect(() => {
    if (sendWhenReady === null) return;
    if (sendWhenReady !== draft) setSendWhenReady(null);
    else if (pageReady) {
      setSendWhenReady(null);
      handleComposerSubmit();
    }
  }, [sendWhenReady, draft, pageReady, handleComposerSubmit]);
  const handleComposerStop = useStableCallback(() => {
    // G-06: only an explicit Stop cancels the server turn; leaving the page or a network drop does not.
    const turn = activeStream.current?.dispatched ? activeStream.current.turn : undefined;
    if (turn) void cancelAiConversationTurn(turn.conversationId, turn.messageId);
    activeStream.current?.controller.abort();
  });
  const handleComposerPhotosChange = useStableCallback((files: File[]) => {
    setSelectedPhotos(files);
    if (failedTurn?.imageObjectPaths) setFailedTurn(null);
  });
  const liveView = useRef({ busy: false, messages, activeId });
  liveView.current = { activeId, busy: streaming || createConversation.isPending || Boolean(verifyingTurn), messages };
  const liveChat = useMemo<LiveChat>(() => ({
    busy: () => liveView.current.busy || sending.current,
    reply: () => {
      const last = liveView.current.messages.at(-1);
      return last?.role === "ASSISTANT" && !last.id.startsWith("local-") ? { id: last.id, text: last.body } : undefined;
    },
    draft: () => {
      const last = liveView.current.messages.at(-1);
      return last?.role === "ASSISTANT" && last.id.startsWith("local-") ? last.body : undefined;
    },
    send: (text) => sendQuickReply(text),
    stop: () => handleComposerStop(),
    conversationId: () => liveView.current.activeId ?? undefined,
  }), []);
  const lastReply = liveView.current.messages.at(-1);
  const cardsInReply = lastReply?.role === "ASSISTANT" && !lastReply.id.startsWith("local-") && lastReply.blocks?.length ? lastReply.id : undefined;
  const startLive = useStableCallback(() => {
    if (!user) {
      // The sign-in page is already on screen there; elsewhere Jassim asks in the conversation.
      if (authRoute) setError("سجّل الدخول أو أنشئ حسابًا لتتكلم مع جاسم بالصوت.");
      else window.dispatchEvent(new CustomEvent("dinar:auth", { cancelable: true, detail: { mode: "REGISTER", forCall: true } }));
      return;
    }
    setError(""); setCallMuted(false); setCalling(true);
  });
  const endLive = useStableCallback((fault?: string) => { setCalling(false); if (fault) setError(fault); });
  const hangUp = useStableCallback(() => endLive());
  const canStopActiveStream = Boolean(
    streaming && activeStream.current?.dispatched && activeStream.current.stoppable,
  );

  const chatComposer = (
    <ChatComposer
      allowCatalogPdf={catalogImportOn}
      pdfRead={pdfReadOn}
      sheetImport={sheetImportOn}
      sheetPhotos={sheetPhotosOn}
      calling={calling}
      signedIn={Boolean(user)}
      onCall={!accountLoading && liveOffered && !calling ? startLive : undefined}
      onEndCall={hangUp}
      muted={callMuted}
      onMute={setCallMuted}
      draft={draft}
      onDraftChange={setDraft}
      onSubmit={handleComposerSubmit}
      onStop={canStopActiveStream ? handleComposerStop : undefined}
      photos={selectedPhotos}
      onPhotosChange={handleComposerPhotosChange}
      canUploadPhotos={Boolean(user)}
      busy={
        streaming || createConversation.isPending || Boolean(addingListingId) || verifyingActiveTurn || Boolean(pdfUploading)
      }
      offline={!online}
      reasoningEffort={reasoningEffort}
      onReasoningEffortChange={setReasoningEffort}
    />
  );

  const composerRegion = (
    <div className="dinar-chat-dock">
      <p className="sr-only" role="status" aria-live="polite" data-testid="cart-confirmation-status">{cartNotice}</p>
      {calling && user && <Suspense fallback={null}><LiveCall chat={liveChat} small={Boolean(cardsInReply)} muted={callMuted} searching={stage === "searching"} searchingWeb={stage === "searchingWeb"} onClose={endLive} /></Suspense>}
      {pdfUploading && (
        <p className="mx-4 mb-2 rounded-lg bg-muted px-3 py-2 text-sm md:mx-10" role="status" aria-live="polite" data-testid="status-pdf-uploading">
          {pdfReadOn ? <>استلمتُ «{pdfUploading}» وأقرؤه الآن…</> : <>استلمتُ «{pdfUploading}» وأقرأ منتجاته الآن… لن يُحفظ شيء قبل موافقتك.</>}
        </p>
      )}
      {error && (
        <div
          className="mx-4 mb-2 rounded-lg bg-destructive-soft px-3 py-2 text-sm text-destructive md:mx-10"
          role="alert"
        >
          <p>{error}</p>
          {verifyingTurn && (
            <button
              type="button"
              disabled={streaming}
              onClick={() => void verifyTurn()}
              className={buttonClass("ghost", "sm", false, "mt-1")}
              data-testid="button-verify-ai-turn"
            >
              تحقق من النتيجة
            </button>
          )}
          {failedTurn && (
            <button
              type="button"
              disabled={streaming || !online}
              onClick={() => void retryTurn()}
              className={buttonClass("ghost", "sm", false, "mt-1")}
              data-testid="button-retry-ai-turn"
            >
              إعادة المحاولة
            </button>
          )}
          {guestHandoffFailed && (
            <button
              type="button"
              disabled={streaming || !online}
              onClick={() => {
                setGuestHandoffFailed(false);
                setGuestHandoffRetry((attempt) => attempt + 1);
              }}
              className={buttonClass("ghost", "sm", false, "mt-1")}
              data-testid="button-retry-guest-handoff"
            >
              إعادة نقل المحادثة
            </button>
          )}
        </div>
      )}
      {!user && !accountLoading && messages.length > 0 && (
        // G4: a guest conversation lives only in this browser tab (sessionStorage).
        <p className="px-4 pb-1.5 text-center text-xs text-muted-foreground" data-testid="guest-temporary-notice">
          محادثة مؤقتة على هذا المتصفح، قد لا تبقى بعد إغلاقه.{" "}
          <button
            type="button"
            className="font-semibold text-primary underline-offset-2 hover:underline"
            onClick={() => window.dispatchEvent(new CustomEvent("dinar:auth", { cancelable: true, detail: { mode: "REGISTER" } }))}
          >
            أنشئ حسابًا مجانيًا لحفظها
          </button>
        </p>
      )}
      {crossMarketOffer && user && activeId && !guestHandoffToResume.current && (
        <div
          className="mx-4 mb-2 flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-sm md:mx-10"
          role="group"
          aria-label="متابعة طلب سابق في هذا السوق"
          data-testid="cross-market-offer"
        >
          <p className="min-w-0 flex-1">أتابع «{crossMarketOffer.request}» في {market?.countryNameAr ?? "هذا السوق"}؟</p>
          <button
            type="button"
            disabled={streaming || !online}
            className={buttonClass("primary", "sm")}
            data-testid="button-cross-market-continue"
            onClick={() => {
              const request = crossMarketOffer.request;
              setCrossMarketOffer(null);
              sendQuickReply(request);
            }}
          >
            تابع هنا
          </button>
          <button
            type="button"
            className={buttonClass("ghost", "sm")}
            data-testid="button-cross-market-dismiss"
            onClick={() => setCrossMarketOffer(null)}
          >
            لا
          </button>
        </div>
      )}
      {checkoutNotice && (
        <p role="status" aria-live="polite" className="px-4 pb-2 text-center text-xs" data-testid="subscription-checkout-return">
          {checkoutNotice}
        </p>
      )}
      {!online && (
        <StreamStatusBanner
          phase="RECOVERABLE_ERROR"
          message="أنت غير متصل حالياً. ستبقى مسودتك محفوظة بأمان حتى يعود الاتصال."
          testId="conversation-offline-banner"
        />
      )}
      {online && verifyingActiveTurn && (
        <StreamStatusBanner
          phase="RECOVERABLE_ERROR"
          testId="conversation-verifying-banner"
        />
      )}
      {user && (
        <Suspense fallback={null}>
          <ChatPushPromptCard userId={user.id} quiet={notices > 0 && !allNotices} all={allNotices} onLines={setUpdateLines} />
        </Suspense>
      )}
      {chatComposer}
          {/* Public legal notice for visitors: one discreet line under the composer instead of a block
          in the conversation (Google OAuth branding reads these links on the home page). Signed-in
          users find the documents, versions and data controls in Settings. */}
      {!user && !accountLoading && (
        <p className="ai-composer-legal" data-testid="welcome-legal-links">
          باستخدامك جاسم توافق على <Link href="/terms">شروط الاستخدام</Link> وتقرّ باطلاعك على <Link href="/privacy">سياسة الخصوصية</Link>.
        </p>
      )}
    </div>
  );

  const tip = (label: string, shortcut?: string) => (
    <TooltipContent side="right" align="center" sideOffset={8} collisionPadding={12} className="ai-tooltip">
      {label}
      {shortcut && <kbd dir="ltr">{shortcut}</kbd>}
    </TooltipContent>
  );

  return (
    <div
      className="dinar-chatgpt ai-shell ai-home relative"
      data-keyboard={keyboardOpen ? "open" : undefined}
      data-identity={identityVerifying ? "verifying" : undefined}
    >
      {backdropReady && <InteractiveCircuitBg />}
      {identityVerifying && (
        // Back from another tab: nothing private shows or can be used until the server confirms
        // who is signed in now.
        <p className="ai-identity-check" role="status" data-testid="identity-verifying">
          يتحقق جاسم من الحساب…
        </p>
      )}
      <button
        type="button"
        aria-label="فتح الشريط الجانبي"
        aria-controls="ai-conversation-history"
        data-testid="button-toggle-conversation-history"
        aria-expanded={sidebarOpen}
        className="ai-mobile-sidebar-trigger pressable"
        onClick={() => setSidebarOpen(true)}
      >
        <DinarMark size={27} aria-hidden />
      </button>
{checkoutMode && (
      <Link
        href="/cart"
        onClick={stashDraft}
        aria-label={unitCount ? `السلة، ${unitCount} وحدة` : "السلة"}
        data-testid="link-cart"
        className="ai-mobile-cart-trigger pressable"
      >
        <ShoppingCart size={22} aria-hidden />
        {unitCount > 0 && (
          <span
            key={unitCount}
            data-testid="badge-cart-units"
            className="num absolute end-0.5 top-0.5 flex h-[18px] min-w-[18px] animate-pop items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold text-accent-foreground ring-2 ring-background"
          >
            {unitCount > 99 ? "99+" : unitCount}
          </span>
        )}
      </Link>
)}
      <div className="ai-home-content flex h-full min-h-0 flex-col" inert={identityVerifying || undefined}>
        <div
          className="ai-layout"
          data-history-open="true"
          data-sidebar-collapsed={sidebarCollapsed}
          data-has-context={Boolean(searchContext)}
          data-context-open={contextOpen}
        >
          <nav className="ai-desktop-rail" aria-label="أدوات جاسم">
            <TooltipProvider delayDuration={300} skipDelayDuration={100}>
              <span className="ai-rail-brand" aria-hidden="true">
                <DinarMark size={30} />
              </span>
              <div className="ai-rail-actions">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      className="ai-rail-action pressable"
                      aria-label="فتح الشريط الجانبي"
                      aria-controls="ai-conversation-history"
                      aria-expanded={!sidebarCollapsed}
                      data-testid="button-expand-conversation-sidebar"
                      onClick={() => setSidebarCollapsed(false)}
                    >
                      <PanelLeftOpen size={19} aria-hidden />
                    </button>
                  </TooltipTrigger>
                  {tip("فتح الشريط الجانبي")}
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label="محادثة جديدة"
                      aria-keyshortcuts="Control+Shift+O Meta+Shift+O"
                      data-testid="button-new-conversation-header"
                      data-active={showWelcome}
                      className="ai-rail-action pressable"
                      onClick={() => window.dispatchEvent(new Event("dinar:new-conversation"))}
                    >
                      <SquarePen size={19} aria-hidden />
                    </button>
                  </TooltipTrigger>
                  {tip("محادثة جديدة", "Ctrl ⇧ O")}
                </Tooltip>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label="البحث في المحادثات"
                      aria-controls="ai-conversation-history"
                      data-testid="button-search-conversations"
                      className="ai-rail-action pressable"
                      onClick={openConversationSearch}
                    >
                      <Search size={19} aria-hidden />
                    </button>
                  </TooltipTrigger>
                  {tip("البحث في المحادثات")}
                </Tooltip>
{checkoutMode && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Link
                      href="/cart"
        onClick={stashDraft}
                      className="ai-rail-action pressable relative"
                      aria-label={unitCount ? `السلة، ${unitCount} وحدة` : "السلة"}
                      data-testid="sidebar-cart"
                    >
                      <ShoppingCart size={19} aria-hidden />
                      {unitCount > 0 && (
                        <span
                          key={unitCount}
                          data-testid="badge-cart-units"
                          className="num absolute end-0.5 top-0.5 flex h-[18px] min-w-[18px] animate-pop items-center justify-center rounded-full bg-accent px-1 text-[10px] font-bold text-accent-foreground ring-2 ring-background"
                        >
                          {unitCount > 99 ? "99+" : unitCount}
                        </span>
                      )}
                    </Link>
                  </TooltipTrigger>
                  {tip("السلة")}
                </Tooltip>
)}
              </div>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type="button"
                    aria-label={user ? `حسابي، ${user.displayName}` : accountLoading ? "الحساب" : "تسجيل الدخول"}
                    data-testid="button-rail-account"
                    className="ai-rail-profile pressable"
                    onClick={() => window.dispatchEvent(new Event("dinar:account"))}
                  >
                    {user ? (
                      <Avatar name={user.displayName} src={user.avatarObjectPath ? `/api/storage${user.avatarObjectPath}` : undefined} size={32} />
                    ) : (
                      <UserRound size={19} aria-hidden />
                    )}
                  </button>
                </TooltipTrigger>
                {tip(user ? "حسابي" : accountLoading ? "الحساب" : "تسجيل الدخول")}
              </Tooltip>
            </TooltipProvider>
          </nav>
          <ConversationSidebar
            open={sidebarOpen && !identityVerifying}
            onOpenChange={setSidebarOpen}
            collapsed={sidebarCollapsed}
          >
            <div className="ai-history-header">
              <span className="ai-sidebar-mark" aria-hidden="true">
                <DinarMark size={30} />
              </span>
              <DinarWordmark className="ai-sidebar-wordmark" />
              <button
                type="button"
                className="ai-sidebar-collapse is-wide-only"
                aria-label="طي الشريط الجانبي"
                aria-expanded={!sidebarCollapsed}
                aria-controls="ai-conversation-history"
                data-testid="button-collapse-conversation-sidebar"
                onClick={() => setSidebarCollapsed(true)}
              >
                <PanelLeftClose size={18} aria-hidden />
              </button>
              <button
                type="button"
                className="ai-sidebar-collapse is-narrow-only"
                aria-label="إغلاق القائمة"
                data-testid="button-close-conversation-drawer"
                onClick={() => setSidebarOpen(false)}
              >
                <X size={19} aria-hidden />
              </button>
            </div>
            <div className="ai-sidebar-top">
              <button
                type="button"
                className="ai-sidebar-new pressable"
                disabled={streaming || createConversation.isPending}
                aria-busy={createConversation.isPending || undefined}
                aria-keyshortcuts="Control+Shift+O Meta+Shift+O"
                title="محادثة جديدة (Ctrl ⇧ O)"
                onClick={() => void startConversation()}
                data-testid="button-new-conversation"
              >
                <SquarePen size={17} aria-hidden />
                <span>محادثة جديدة</span>
              </button>
              <button
                type="button"
                className="ai-sidebar-search-toggle"
                aria-label="البحث في المحادثات"
                title="البحث في المحادثات"
                aria-expanded={historySearchOpen}
                aria-controls="ai-history-search"
                data-testid="button-sidebar-search"
                onClick={() => {
                  if (historySearchOpen) { setHistorySearchOpen(false); setHistoryQuery(""); }
                  else openConversationSearch();
                }}
              >
                {historySearchOpen ? <X size={18} aria-hidden /> : <Search size={18} aria-hidden />}
              </button>
            </div>
            {historySearchOpen && (
              <label className="ai-history-search" id="ai-history-search">
                <Search size={16} aria-hidden />
                <input
                  ref={conversationSearchRef}
                  id="input-conversation-search"
                  type="search"
                  value={historyQuery}
                  onChange={(event) => setHistoryQuery(event.target.value)}
                  placeholder="ابحث في محادثاتك"
                  aria-label="البحث في المحادثات"
                  data-testid="input-conversation-search"
                />
              </label>
            )}
            {(navItems.length > 0 || checkoutMode) && (
              <nav className="ai-sidebar-shortcuts" aria-label="إدارة جاسم">
                {navItems.map(({ label, icon: Icon, testId, onSelect }) => (
                  <button
                    key={testId}
                    type="button"
                    className="ai-sidebar-shortcut"
                    data-testid={testId}
                    disabled={streaming}
                    onClick={onSelect}
                  >
                    <Icon size={18} aria-hidden />
                    <span>{label}</span>
                  </button>
                ))}
                {checkoutMode && (
                  <Link
                    href="/cart"
                    onClick={stashDraft}
                    className="ai-sidebar-shortcut"
                    data-testid="footer-cart"
                    aria-label={unitCount ? `السلة، ${unitCount} وحدة` : "السلة"}
                  >
                    <ShoppingCart size={18} aria-hidden />
                    <span>السلة</span>
                    {unitCount > 0 && (
                      <span className="ai-sidebar-cart-count num" data-testid="badge-cart-units">
                        {unitCount > 99 ? "99+" : unitCount}
                      </span>
                    )}
                  </Link>
                )}
              </nav>
            )}
            <div id="conversation-history-list" className="ai-history-list">
              {accountLoading ? (
                <div className="space-y-2 px-2" aria-busy="true">
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                </div>
              ) : !user ? (
                <p className="ai-history-empty">
                  سجّل الدخول لحفظ محادثاتك والعودة إليها من أي جهاز.
                </p>
              ) : conversations.isLoading ? (
                <div className="space-y-2 px-2" aria-busy="true">
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                  <Skeleton className="h-9 w-full" />
                </div>
              ) : conversations.isError ? (
                <ErrorState compact onRetry={() => conversations.refetch()} />
              ) : visibleConversations.length === 0 ? (
                <p className="ai-history-empty">
                  {historyQuery.trim() ? "لا توجد محادثات مطابقة." : "لا توجد محادثات بعد."}
                </p>
              ) : (
                <div className="ai-history-groups">
                  {conversationGroups.map(([label, group]) => (
                    <section key={label} className="ai-history-group" aria-label={label}>
                      <h3>{label}</h3>
                      {group.map((conversation) => (
                        <ConversationItem
                          key={conversation.id}
                          conversation={conversation}
                          repeated={repeatedTitles.has(conversation.title)}
                          active={activeId === conversation.id}
                          deleteDisabled={streaming || deleteConversation.isPending || copyConversation.isPending}
                          copyDisabled={streaming || copyConversation.isPending}
                          onCopyId={handleCopyConversationId}
                          onSelectId={handleSelectConversationId}
                          onRenameId={handleRenameConversationId}
                          onDeleteItem={handleDeleteConversationItem}
                        />
                      ))}
                    </section>
                  ))}
                </div>
              )}
              {user && !historyQuery.trim() && (showAllConversations || visibleConversations.length < conversationList.length) && (
                <button
                  type="button"
                  className="ai-history-toggle"
                  aria-controls="conversation-history-list"
                  aria-expanded={showAllConversations}
                  data-testid="button-toggle-all-conversations"
                  onClick={() => setShowAllConversations((showAll) => !showAll)}
                >
                  {showAllConversations ? "عرض الأحدث" : "عرض الكل"}
                </button>
              )}
            </div>
            {sidebarAd.current && <SidebarSponsored collapsed={sidebarCollapsed} onOpenListing={openAdProduct} conversationId={activeId} {...sidebarAd.current} />}
            <div className="ai-sidebar-footer">
              <button
                type="button"
                onClick={() => {
                  setSidebarOpen(false);
                  window.dispatchEvent(new Event("dinar:account"));
                }}
                className="ai-sidebar-account"
                aria-label={user ? `حسابي: ${user.displayName}` : accountLoading ? "الحساب" : "تسجيل الدخول"}
                data-testid="link-history-account"
              >
                {user ? (
                  <Avatar name={user.displayName} src={user.avatarObjectPath ? `/api/storage${user.avatarObjectPath}` : undefined} size={32} />
                ) : (
                  <span className="ai-sidebar-account-guest" aria-hidden><UserRound size={17} /></span>
                )}
                <strong dir="auto">{user ? user.displayName : accountLoading ? "الحساب" : "تسجيل الدخول"}</strong>
              </button>
              {user && (
                <Suspense fallback={null}>
                  <UsageSidebarCard
                    disabled={streaming}
                    premiumTrialSelected={modelPreference === "PREMIUM_TRIAL"}
                    onUsePremiumTrial={handleUsePremiumTrial}
                    onOpenInChat={handleOpenUsageInChat}
                  />
                </Suspense>
              )}
              <MarketChip compact className="ai-sidebar-market" />
              <button
                type="button"
                onClick={() => {
                  setSidebarOpen(false);
                  window.dispatchEvent(new Event("dinar:settings"));
                }}
                className="ai-sidebar-settings"
                aria-label="الإعدادات"
                title="الإعدادات"
                data-testid="link-history-settings"
              >
                <Settings size={18} aria-hidden />
              </button>
            </div>
          </ConversationSidebar>

          <section
            className={cn(
              "dinar-chat-conversation ai-conversation",
              showWelcome && "dinar-chat-empty",
            )}
            data-has-context={Boolean(searchContext && !showWelcome)}
            aria-label="محادثة جاسم"
          >
            {searchContext && !showWelcome && (
              <button
                type="button"
                className="ai-context-launch"
                aria-controls="ai-context-drawer"
                aria-expanded={contextDrawerOpen}
                data-testid="button-open-search-context-desktop"
                onClick={() => setContextDrawerOpen(true)}
              >
                <SlidersHorizontal size={16} aria-hidden />
                سياق البحث
              </button>
            )}
            {detail.isError ? (
              <div className="ai-state-region flex items-center justify-center px-5">
                <ErrorState compact onRetry={() => detail.refetch()} />
              </div>
            ) : detail.isLoading && activeId && !localMessages?.length ? (
              <div
                className="ai-state-region space-y-5 p-5 md:p-8"
                aria-busy="true"
              >
                <Skeleton className="h-16 w-3/4" />
                <Skeleton className="ms-auto h-24 w-2/3" />
                <Skeleton className="h-36 w-full" />
              </div>
            ) : messages.length === 0 || authRoute ? (
              <>
                <div
                  className="ai-home-scroll"
                  data-testid="home-scroll-region"
                >
                  <div className="ai-home-stack">
                    {authRoute ? (
                      // Login and registration inside the conversation (approved interface): same ground, sidebar, composer.
                      <AuthPage register={authRoute === "register"} frame="chat" />
                    ) : (<>
                    {noticeSlot}
                    <div className="ai-home-top">
                      {!accountLoading && <HomeBanner key={user?.id ?? "guest"} onOpenListing={openAdProduct} onState={setTopAd} />}
                      {bird(true)}
                    </div>
                    {user && !activeId && (
                      <UnfinishedOperations
                        userId={user.id}
                        onOpen={(conversationId) => {
                          if (streaming) return;
                          shouldAutoFollow.current = true;
                          setShowJumpToBottom(false);
                          setActiveId(conversationId);
                        }}
                      />
                    )}
                    {adProductCard}
                    <Welcome
                      onStarter={handleWelcomeStarter}
                      onCompose={composeStarter}
                      busy={accountLoading || !online || streaming || createConversation.isPending}
                      onImage={handleWelcomeImage}
                    />
                    </>)}
                  </div>
                </div>
              </>
            ) : (
              <div className="ai-thread-region">
                {noticeSlot}
                {bird(false)}
                {(onScreen || !streaming) && !notices && <SponsoredStrip key={activeId ?? "guest"} conversationId={activeId ?? undefined} onScreen={onScreen} resultsHaveAd={onScreen?.hasAd} onOpenListing={openAdProduct} onState={setTopAd} />}
                <div
                  ref={conversationViewportRef}
                  role="log"
                  aria-live="off"
                  onScroll={handleConversationScroll}
                  onClickCapture={(event) => {
                    const target = event.target as Element;
                    const results = target.closest("[data-opens-details]")?.closest('[data-testid^="ai-results-"]:is(section)');
                    held.current = results ? { place: () => results.querySelector("[data-shown-details]"), until: Date.now() + HOLD_MS } : null;
                    if (results) shouldAutoFollow.current = false;
                  }}
                  onWheel={(event) => {
                    held.current = null;
                    if (event.deltaY)
                      userScrollUntil.current = Date.now() + 1500;
                  }}
                  onPointerDown={(event) => {
                    if (event.target === event.currentTarget)
                      userScrollUntil.current = Date.now() + 3000;
                  }}
                  onTouchStart={(event) => {
                    const touch = event.touches[0];
                    if (touch)
                      touchOrigin.current = {
                        x: touch.clientX,
                        y: touch.clientY,
                      };
                  }}
                  onTouchMove={(event) => {
                    held.current = null;
                    const touch = event.touches[0];
                    const origin = touchOrigin.current;
                    if (
                      touch &&
                      origin &&
                      Math.abs(touch.clientY - origin.y) >
                        Math.abs(touch.clientX - origin.x)
                    )
                      userScrollUntil.current = Date.now() + 1500;
                  }}
                  onKeyDown={(event) => {
                    if (
                      [
                        "ArrowUp",
                        "ArrowDown",
                        "PageUp",
                        "PageDown",
                        "Home",
                        "End",
                        " ",
                      ].includes(event.key)
                    )
                      userScrollUntil.current = Date.now() + 1500;
                  }}
                  onFocusCapture={() => {
                    userScrollUntil.current = Date.now() + 1500;
                  }}
                  data-testid="conversation-thread"
                  className="ai-thread"
                >
                  <ActiveConversationContext.Provider value={activeId}>
                  <CardContinuityProvider
                    key={activeId ?? (guestHandoffId.current ? `guest:${guestHandoffId.current}` : "none")}
                    scopeKey={activeId ?? (guestHandoffId.current ? `guest:${guestHandoffId.current}` : undefined)}
                  >
                  <div
                    ref={threadContentRef}
                    className="mx-auto flex w-full max-w-[960px] flex-col gap-6"
                  >
                    {hasOlderMessages && (
                      <button
                        type="button"
                        className={buttonClass("ghost", "sm", false, "mx-auto")}
                        onClick={loadOlderMessages}
                        data-testid="button-load-older-messages"
                      >
                        تحميل رسائل أقدم
                      </button>
                    )}
                    <Suspense
                      fallback={
                        <div className="space-y-4 py-2" aria-busy="true">
                          <Skeleton className="h-14 w-2/3 rounded-2xl" />
                          <Skeleton className="ms-auto h-20 w-3/4 rounded-2xl" />
                        </div>
                      }
                    >
                      {visibleMessages
                        .filter(
                          (message) => message.body || message.blocks.length,
                        )
                        .map((message) => {
                          // Its place is still marked, so what follows the conversation's messages counts them all.
                          if (replaced.get(message.id) === "GONE") return <article key={message.id} hidden data-testid={`message-${message.role.toLowerCase()}-${message.id}`} />;
                          const turnBusy =
                            streaming ||
                            createConversation.isPending ||
                            verifyingActiveTurn;
                          const messageBusy =
                            message.role === "USER" || message.blocks.length > 0
                              ? turnBusy
                              : false;
                          const relevantAddingId =
                            addingListingId &&
                            message.blocks.some((b) =>
                              (b.payload?.listings as { id?: string }[] | undefined)?.some(
                                (l) => l.id === addingListingId,
                              ),
                            )
                              ? addingListingId
                              : undefined;
                          return (
                            <LastMessageContext.Provider key={message.id} value={message.id === messages.at(-1)?.id}>
                            <MessageBubble
                              message={message}
                              wordsOnly={replaced.has(message.id)}
                              onEdit={user && activeId ? editOwnMessage : undefined}
                              activeWorkflow={
                                message.id === latestWorkflowMessageId ||
                                message.id === openDraftMessageId ||
                                message.id === openReviewMessageId ||
                                message.id === openOfferMessageId ||
                                (Boolean(reopenRequest) && message.id === newestReview?.id)
                              }
                              resumeRequest={message.id === newestReview?.id ? reopenRequest : undefined}
                              // G5: a guest sees the newest results' buttons too; adding asks for an
                              // account (addListing) and resumes after sign-in as a review.
                              activeResults={Boolean(
                                (user ? activeId : true) &&
                                message.id === latestResultMessageId,
                              )}
                              addingListingId={relevantAddingId}
                              onAdd={addListing}
                              onSend={sendQuickReply}
                              onSelectMarket={resumeGuestMarket}
                              busy={messageBusy}
                              newest={message.id === visibleMessages.at(-1)?.id}
                            />
                            </LastMessageContext.Provider>
                          );
                        })}
                    </Suspense>
                    {adProductCard}
                    {/* In a call the ball shows the work, as in any talk. */}
                    {stage && !calling && (
                      <div
                        className="ai-typing ai-message-in"
                        data-testid="ai-typing"
                        data-stage={stage}
                      >
                        <span className="ai-assistant-avatar ai-typing-avatar" aria-hidden>
                          <DinarMark size={20} className="ai-typing-mark" />
                        </span>
                        <ConversationStageSteps stage={stage} dir="rtl" />
                      </div>
                    )}
                  </div>
                  </CardContinuityProvider>
                  </ActiveConversationContext.Provider>
                </div>
                {(canScrollUp || showJumpToBottom) && (
                  <div className="ai-jump-to-bottom">
                    {canScrollUp && (
                      <button
                        type="button"
                        aria-label="الانتقال لبداية الرسالة أو للأعلى"
                        title="الانتقال لبداية الرسالة أو للأعلى"
                        className="ai-jump-button pointer-events-auto"
                        onClick={jumpToTopOrMessageStart}
                        data-testid="button-scroll-up"
                      >
                        <ArrowUp size={15} aria-hidden />
                      </button>
                    )}
                    {showJumpToBottom && (
                      <button
                        type="button"
                        aria-label={streaming ? "العودة لأحدث رد جارٍ بثّه" : "العودة للأسفل"}
                        title={streaming ? "العودة لأحدث رد جارٍ بثّه" : "العودة للأسفل"}
                        className="ai-jump-button pointer-events-auto"
                        data-streaming={streaming || undefined}
                        onClick={jumpToLatest}
                        data-testid="button-return-to-latest"
                      >
                        <ArrowDown size={15} aria-hidden />
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* One pinned composer for the empty and the active conversation: the content above it
                scrolls inside its own region, so the input is always on screen on first load. */}
            {composerRegion}
          </section>
          {searchContext && (
            <aside
              className={cn("ai-context-panel", !contextOpen && "is-collapsed")}
              dir="rtl"
              aria-label="سياق البحث الحالي"
              data-testid="search-context-panel"
            >
              <div className="ai-context-heading">
                <span className="ai-context-heading-label">سياق المحادثة</span>
                <button
                  type="button"
                  aria-label={contextOpen ? "طي سياق البحث" : "إظهار سياق البحث"}
                  aria-expanded={contextOpen}
                  className="ai-context-toggle"
                  onClick={() => setContextOpen((open) => !open)}
                >
                  <PanelRightClose size={17} aria-hidden />
                </button>
              </div>
              {contextOpen && <div className="ai-context-content">{contextBody}</div>}
            </aside>
          )}
          {searchContext && (
            <Dialog.Root
              open={contextDrawerOpen && !identityVerifying}
              onOpenChange={setContextDrawerOpen}
            >
              <Dialog.Portal>
                <Dialog.Overlay className="ai-context-overlay" />
                <Dialog.Content
                  id="ai-context-drawer"
                  dir="rtl"
                  className="ai-context-drawer"
                  data-testid="search-context-drawer"
                  onCloseAutoFocus={(event) => {
                    event.preventDefault();
                    contextButtonRef.current?.focus();
                  }}
                >
                  <Dialog.Title className="sr-only">سياق البحث</Dialog.Title>
                  <Dialog.Description className="sr-only">
                    معايير البحث المرتبطة بالنتائج الحالية.
                  </Dialog.Description>
                  <div className="ai-context-drawer-header">
                    <span className="ai-context-heading-label">سياق المحادثة</span>
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        className="ai-context-toggle"
                        aria-label="إغلاق سياق البحث"
                      >
                        <X size={18} aria-hidden />
                      </button>
                    </Dialog.Close>
                  </div>
                  <div className="ai-context-content">{contextBody}</div>
                </Dialog.Content>
              </Dialog.Portal>
            </Dialog.Root>
          )}
        </div>
      </div>
      <Sheet open={Boolean(openedOrder)} onOpenChange={(open) => { if (!open) setOpenedOrder(""); }} title="الطلب" testId="notice-order-sheet">
        {openedOrder && <Suspense fallback={<Skeleton className="m-4 h-40 rounded-xl" />}><NoticeOrder orderId={openedOrder} /></Suspense>}
      </Sheet>
      <ConfirmDialog
        open={Boolean(conversationToDelete)}
        onOpenChange={(open) => {
          if (deleteConversation.isPending) return;
          if (!open) {
            setConversationToDelete(null);
            setDeleteConversationError("");
          }
        }}
        title="حذف المحادثة؟"
        body={
          conversationToDelete
            ? `سيتم حذف «${conversationToDelete.title}» مع جميع رسائلها وبطاقاتها نهائيًا. لا يمكن التراجع عن هذا الإجراء.`
            : undefined
        }
        confirmLabel="حذف المحادثة"
        cancelLabel="إبقاء المحادثة"
        tone="danger"
        onConfirm={() => void confirmDeleteConversation()}
        loading={deleteConversation.isPending}
        icon={<Trash2 size={20} aria-hidden />}
      >
        {deleteConversationError && (
          <p
            className="rounded-lg bg-destructive-soft px-3 py-2 text-sm text-destructive"
            role="alert"
          >
            {deleteConversationError}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}
