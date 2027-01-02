import React, { lazy, Suspense, useEffect, useRef, type ReactNode } from "react";
import { useLocation } from "wouter";

export { useActionableOrders } from "./use-actionable-orders";

const LazySiteSidebar = lazy(() =>
  import("./SiteChrome").then((m) => ({ default: m.SiteSidebar })),
);
const LazyTopBar = lazy(() =>
  import("./SiteChrome").then((m) => ({ default: m.TopBar })),
);
const LazyBottomNav = lazy(() =>
  import("./SiteChrome").then((m) => ({ default: m.BottomNav })),
);
const LazyFooter = lazy(() =>
  import("./SiteChrome").then((m) => ({ default: m.Footer })),
);

/** Screens that own the bottom of the viewport (purchase bars, composer, wizards). */
const FOCUS_ROUTES = [
  /^\/listings\/[^/]+$/,
  /^\/cart$/,
  /^\/checkout$/,
  /^\/orders\/[^/]+$/,
  /^\/seller\/new$/,
  /^\/seller\/offers\/[^/]+\/edit$/,
];
const BARE_ROUTES = [/^\/login$/, /^\/register$/];
/** A text to read: a slim bar and the text, without the earlier site menu. */
const READING_ROUTES = [/^\/privacy$/, /^\/terms$/, /^\/policies(?:\/|$)/];

export function AppShell({
  children,
  chatOnly = false,
}: {
  children: ReactNode;
  chatOnly?: boolean;
}) {
  const [location] = useLocation();
  const hasNavigatedRef = useRef(false);
  const initialLocationRef = useRef(location);
  useEffect(() => {
    if (location !== initialLocationRef.current) {
      hasNavigatedRef.current = true;
    }
  }, [location]);

  // Login and registration render inside the conversation page (approved interface, 29/11).
  const chat = chatOnly || location === "/" || location === "/ai" || location === "/login" || location === "/register";
  const focus = FOCUS_ROUTES.some((r) => r.test(location));
  const reading = READING_ROUTES.some((r) => r.test(location));
  const bare = reading || BARE_ROUTES.some((r) => r.test(location));
  const shouldAnimateRoute = hasNavigatedRef.current || location !== initialLocationRef.current;

  return (
    <div className="app-shell min-h-[100dvh] bg-background" data-page={chat ? "chat" : "site"}>
      <a
        href="#main"
        className="sr-only z-[90] rounded-md bg-primary px-4 py-2 text-primary-foreground focus:not-sr-only focus:fixed focus:start-3 focus:top-3"
      >
        تخطَّ إلى المحتوى
      </a>
      {!bare && !chat && (
        <Suspense fallback={null}>
          <LazySiteSidebar location={location} />
        </Suspense>
      )}
      <div
        className="app-shell-main"
        data-sidebar={bare ? "none" : chat ? "chat" : "site"}
      >
        {!chat && (
          <Suspense fallback={<div className="h-[var(--topbar-h)] border-b border-border/70 bg-background/88" />}>
            <LazyTopBar location={location} minimal={bare} />
          </Suspense>
        )}
        <main
          id="main"
          tabIndex={-1}
          className="app-main"
          data-bar={chat ? "chat" : focus ? "action" : bare ? "none" : "nav"}
        >
          <div key={location} className={shouldAnimateRoute ? "animate-fade" : undefined}>
            {children}
          </div>
        </main>
        {!focus && !bare && !chat && (
          <Suspense fallback={null}>
            <LazyBottomNav location={location} />
          </Suspense>
        )}
        {!bare && !chat && (
          <Suspense fallback={null}>
            <LazyFooter />
          </Suspense>
        )}
      </div>
    </div>
  );
}
