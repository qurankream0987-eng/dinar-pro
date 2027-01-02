import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Redirect, Route, Router as WouterRouter, Switch, useLocation } from "wouter";
import { ErrorBoundary } from "@/components/error-boundary";
import { AccountProvider, useAccount } from "./account/Account";
import { CartProvider } from "./cart/CartContext";
import { AppShell } from "./features/AppShell";
import { MarketSheetProvider } from "./features/MarketSelector";
import { Skeleton } from "./ui/Feedback";
import AiPage from "./pages/Ai";

const AuthPage = lazy(() =>
  import("./pages/Auth").then((m) => ({ default: m.AuthPage })),
);
const Protected = lazy(() =>
  import("./pages/Auth").then((m) => ({ default: m.Protected })),
);
const NotFoundPage = lazy(() =>
  import("./pages/Static").then((m) => ({ default: m.NotFoundPage })),
);
const LazyToaster = lazy(() =>
  import("./ui/Toaster").then((m) => ({ default: m.Toaster })),
);

// Conversation is the first paint; secondary workflows are loaded on demand.
const SearchPage = lazy(() => import("./pages/Search"));
const Home = lazy(() => import("./pages/Home"));
const OfferDetails = lazy(() => import("./pages/OfferDetails"));
const CartPage = lazy(() => import("./pages/Cart"));
const SmartStorePreview = import.meta.env.DEV ? lazy(() => import("./pages/dev/SmartStorePreview")) : undefined;
const CheckoutPage = lazy(() => import("./pages/Checkout"));
const ConnectSetupPage = lazy(() => import("./pages/ConnectSetup"));
const ConnectManualLinkPage = lazy(() => import("./pages/ConnectManualLink"));
const OrderDetailsPage = lazy(() => import("./pages/OrderDetails"));
const SellerDashboard = lazy(() => import("./pages/seller/SellerDashboard"));
const SellerOffers = lazy(() => import("./pages/seller/SellerOffers"));
const CreateOffer = lazy(() => import("./pages/seller/CreateOffer"));
const EditOffer = lazy(() => import("./pages/seller/EditOffer"));
const DuesPage = lazy(() => import("./pages/seller/Dues"));
const PayoutsPage = lazy(() => import("./pages/seller/Payouts"));
const AdminMarketsPage = lazy(() => import("./pages/admin/AdminMarkets"));
const AdminArabMarketsPage = lazy(() => import("./pages/admin/AdminArabMarkets"));
const AdminSecretsSetupPage = lazy(() => import("./pages/admin/AdminSecretsSetup"));
const AdminCategoriesPage = lazy(() => import("./pages/admin/AdminCategories"));
const AdminPromotionsPage = lazy(() => import("./pages/admin/AdminPromotions"));
const AdminAdPlacementsPage = lazy(() => import("./pages/admin/AdminAdPlacements"));
const AdminDisputesPage = lazy(() => import("./pages/admin/AdminDisputes"));
const AdminRefundsPage = lazy(() => import("./pages/admin/AdminRefunds"));
const AdminTrustSafetyPage = lazy(() => import("./pages/admin/AdminTrustSafety"));
const AdminLegalReadinessPage = lazy(
  () => import("./pages/admin/AdminLegalReadiness"),
);
const PoliciesIndexPage = lazy(() =>
  import("./pages/Policies").then((m) => ({ default: m.PoliciesIndexPage })),
);
const PolicyPage = lazy(() =>
  import("./pages/Policies").then((m) => ({ default: m.PolicyPage })),
);
const FixedPolicyPage = lazy(() =>
  import("./pages/Policies").then((m) => ({ default: m.FixedPolicyPage })),
);
const ProfilePage = lazy(() =>
  import("./pages/Account").then((m) => ({ default: m.ProfilePage })),
);
const SettingsPage = lazy(() =>
  import("./pages/Account").then((m) => ({ default: m.SettingsPage })),
);
const NotificationsPage = lazy(() =>
  import("./pages/Account").then((m) => ({ default: m.NotificationsPage })),
);
const PublicBusinessPage = lazy(() => import("./pages/PublicBusiness"));
const ConnectPage = lazy(() => import("./pages/Connect"));
const AdminConnectPage = lazy(() => import("./pages/admin/AdminConnect"));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 15000,
      retry: (count, error) => {
        const status = (error as { status?: number })?.status;
        return status !== undefined && status < 500 ? false : count < 2;
      },
      refetchOnWindowFocus: false,
    },
  },
});

// Keep standalone marketplace pages available in source while the public
// experience is intentionally limited to the DINAR conversation.
const CHAT_ONLY_MODE = true;

const CHAT_ONLY_ADMIN_ROUTES = new Set([
  "/admin/secrets-setup",
  "/admin/connect",
  "/admin/markets",
  "/admin/arab-markets",
  "/admin/categories",
  "/admin/promotions",
  "/admin/disputes",
  "/admin/refunds",
  "/admin/trust-safety",
  "/admin/legal-readiness",
]);
const CHAT_ONLY_SELLER_ROUTES = new Set(["/seller/payouts"]);
const CHAT_ONLY_ACCOUNT_ROUTES = new Set([
  "/discover",
  "/search",
  "/cart",
  "/seller",
  "/seller/offers",
  "/seller/dues",
  "/notifications",
  "/connect",
  "/login",
  "/register",
  "/profile",
  "/settings",
]);
// Policy surfaces stay reachable in chat-only mode (also linked from the chat).
const isPolicyRoute = (location: string) =>
  location === "/privacy" || location === "/terms" || location === "/policies" || location.startsWith("/policies/");
// D3-A: a business's public storefront is a DINAR-hosted page, reachable from the conversation.
// A product has its own public page too: it is what a shared link opens.
const isPublicPage = (location: string) => location === "/connect/setup" || /^\/(?:business|listings)\/[A-Za-z0-9_-]{1,80}$/u.test(location) || /^\/connect\/manual\/[A-Za-z0-9_-]{43}$/u.test(location);
// A seller's "edit" link opens their listings in the conversation, where editing happens.
const isListingEdit = (location: string) => /^\/seller\/offers\/[A-Za-z0-9_-]{1,80}\/edit$/u.test(location);
function PageFallback() {
  return (
    <div
      className="container-app space-y-3 pt-6"
      aria-busy="true"
      aria-label="جارٍ التحميل"
    >
      <Skeleton className="h-8 w-44" />
      <Skeleton className="h-40 w-full rounded-xl" />
      <Skeleton className="h-24 w-full rounded-xl" />
    </div>
  );
}

const guard = (node: ReactNode) => <Protected>{node}</Protected>;

function Routes() {
  const [location, setLocation] = useLocation();
  const searchParams = new URLSearchParams(window.location.search);
  const searchQuery = (searchParams.get("q") ?? searchParams.get("category") ?? "").trim();
  useEffect(() => {
    if (
      CHAT_ONLY_MODE &&
      location !== "/" &&
      location !== "/ai" &&
      location !== "/orders" &&
      !(import.meta.env.DEV && location === "/dev/smart-store") &&
      !CHAT_ONLY_ADMIN_ROUTES.has(location) &&
      !CHAT_ONLY_SELLER_ROUTES.has(location) &&
      !CHAT_ONLY_ACCOUNT_ROUTES.has(location) &&
      !isPolicyRoute(location) &&
      !isPublicPage(location) &&
      !isListingEdit(location)
    ) {
      setLocation("/", { replace: true });
    }
  }, [location, setLocation]);

  const routeTree = CHAT_ONLY_MODE ? (
    <Switch>
      <Route path="/" component={AiPage} />
      <Route path="/ai" component={AiPage} />
      <Route path="/orders">
        <Redirect to="/ai?openOrders=1" />
      </Route>
      {SmartStorePreview && <Route path="/dev/smart-store"><SmartStorePreview /></Route>}
      <Route path="/cart"><Redirect replace to="/ai?openSurface=cart" /></Route>
      <Route path="/seller/offers"><Redirect to="/ai?openSurface=listings" /></Route>
      <Route path="/seller/offers/:id/edit"><Redirect to="/ai?openSurface=listings" /></Route>
      <Route path="/seller/dues"><Redirect to="/ai?openSurface=dues" /></Route>
      <Route path="/seller"><Redirect to="/ai?sell=1" /></Route>
      <Route path="/discover"><Redirect to={`/ai?ask=${encodeURIComponent("ابحث عن ")}`} /></Route>
      <Route path="/search"><Redirect to={`/ai?ask=${encodeURIComponent(`ابحث عن ${searchQuery}`)}`} /></Route>
      {/* Login and registration live inside the conversation page (approved interface, 29/11). */}
      <Route path="/login" component={AiPage} />
      <Route path="/register" component={AiPage} />
      <Route path="/notifications">{guard(<NotificationsPage />)}</Route>
      <Route path="/profile">{guard(<ProfilePage />)}</Route>
      <Route path="/settings">{guard(<SettingsPage />)}</Route>
      <Route path="/connect">{guard(<ConnectPage />)}</Route>
      <Route path="/admin/arab-markets">{guard(<AdminArabMarketsPage />)}</Route>
      <Route path="/admin/secrets-setup">{guard(<AdminSecretsSetupPage />)}</Route>
      <Route path="/admin/markets">{guard(<AdminMarketsPage />)}</Route>
      <Route path="/admin/connect">{guard(<AdminConnectPage />)}</Route>
      <Route path="/admin/categories">{guard(<AdminCategoriesPage />)}</Route>
      <Route path="/admin/promotions">{guard(<AdminPromotionsPage />)}</Route>
      <Route path="/admin/ad-placements">{guard(<AdminAdPlacementsPage />)}</Route>
      <Route path="/admin/disputes">{guard(<AdminDisputesPage />)}</Route>
      <Route path="/admin/trust-safety">{guard(<AdminTrustSafetyPage />)}</Route>
      <Route path="/admin/legal-readiness">{guard(<AdminLegalReadinessPage />)}</Route>
      <Route path="/privacy"><FixedPolicyPage policyKey="privacy" /></Route>
      <Route path="/terms"><FixedPolicyPage policyKey="terms" /></Route>
      <Route path="/admin/refunds">{guard(<AdminRefundsPage />)}</Route>
      <Route path="/seller/payouts">{guard(<PayoutsPage />)}</Route>
      <Route path="/policies" component={PoliciesIndexPage} />
      <Route path="/policies/:key" component={PolicyPage} />
      <Route path="/listings/:id"><OfferDetails /></Route>
      <Route path="/business/:id" component={PublicBusinessPage} />
      <Route path="/connect/setup" component={ConnectSetupPage} />
      <Route path="/connect/manual/:token" component={ConnectManualLinkPage} />
      <Route component={AiPage} />
    </Switch>
  ) : (
    <Switch>
      <Route path="/" component={AiPage} />
      <Route path="/discover" component={Home} />
      <Route path="/search" component={SearchPage} />
      <Route path="/ai" component={AiPage} />
      <Route path="/login">
        <AuthPage />
      </Route>
      <Route path="/register">
        <AuthPage register />
      </Route>
      <Route path="/privacy"><FixedPolicyPage policyKey="privacy" /></Route>
      <Route path="/terms"><FixedPolicyPage policyKey="terms" /></Route>
      <Route path="/policies" component={PoliciesIndexPage} />
      <Route path="/policies/:key" component={PolicyPage} />
      <Route path="/listings/:id">
        <OfferDetails />
      </Route>
      <Route path="/business/:id" component={PublicBusinessPage} />
      <Route path="/connect/setup" component={ConnectSetupPage} />
      <Route path="/connect/manual/:token" component={ConnectManualLinkPage} />
      <Route path="/cart">{guard(<CartPage />)}</Route>
      <Route path="/checkout">{guard(<CheckoutPage />)}</Route>
      <Route path="/orders">
        <Redirect to="/ai?openOrders=1" />
      </Route>
      <Route path="/orders/:id">{guard(<OrderDetailsPage />)}</Route>
      <Route path="/notifications">{guard(<NotificationsPage />)}</Route>
      <Route path="/profile">{guard(<ProfilePage />)}</Route>
      <Route path="/settings">{guard(<SettingsPage />)}</Route>
      <Route path="/seller">{guard(<SellerDashboard />)}</Route>
      <Route path="/seller/new">{guard(<CreateOffer />)}</Route>
      <Route path="/seller/offers">{guard(<SellerOffers />)}</Route>
      <Route path="/seller/offers/:id/edit">{guard(<EditOffer />)}</Route>
      <Route path="/seller/dues">{guard(<DuesPage />)}</Route>
      <Route path="/seller/payouts">{guard(<PayoutsPage />)}</Route>
      <Route path="/admin/arab-markets">{guard(<AdminArabMarketsPage />)}</Route>
      <Route path="/admin/secrets-setup">{guard(<AdminSecretsSetupPage />)}</Route>
      <Route path="/admin/markets">{guard(<AdminMarketsPage />)}</Route>
      <Route path="/admin/categories">{guard(<AdminCategoriesPage />)}</Route>
      <Route path="/admin/promotions">{guard(<AdminPromotionsPage />)}</Route>
      <Route path="/admin/ad-placements">{guard(<AdminAdPlacementsPage />)}</Route>
      <Route path="/admin/disputes">{guard(<AdminDisputesPage />)}</Route>
      <Route path="/admin/trust-safety">{guard(<AdminTrustSafetyPage />)}</Route>
      <Route path="/admin/legal-readiness">{guard(<AdminLegalReadinessPage />)}</Route>
      <Route path="/admin/refunds">{guard(<AdminRefundsPage />)}</Route>
      <Route component={NotFoundPage} />
    </Switch>
  );

  return (
    <ErrorBoundary resetKey={location}>
      <Suspense fallback={<PageFallback />}>
        {routeTree}
      </Suspense>
    </ErrorBoundary>
  );
}

const PolicyAcceptanceGate = lazy(() => import("./features/legal/PolicyAcceptanceGate").then((m) => ({ default: m.PolicyAcceptanceGate })));
/** Reading a policy, and the page that exports or deletes the account, never wait for an acceptance. */
function PolicyAcceptance() {
  const [location] = useLocation();
  const { user } = useAccount();
  if (!user || isPolicyRoute(location) || location === "/settings") return null;
  return <Suspense fallback={null}><PolicyAcceptanceGate key={user.id} userId={user.id} /></Suspense>;
}

function DeferredToaster() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const win = window as Window & {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      };
      if (win.requestIdleCallback) {
        win.requestIdleCallback(() => setReady(true), { timeout: 1500 });
      } else {
        setReady(true);
      }
    }, 3200);
    return () => window.clearTimeout(timer);
  }, []);
  if (!ready) return null;
  return (
    <Suspense fallback={null}>
      <LazyToaster />
    </Suspense>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AccountProvider>
        <CartProvider>
          <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, "")}>
            <MarketSheetProvider>
              <AppShell>
                <Routes />
                <PolicyAcceptance />
              </AppShell>
            </MarketSheetProvider>
          </WouterRouter>
          <DeferredToaster />
        </CartProvider>
      </AccountProvider>
    </QueryClientProvider>
  );
}
