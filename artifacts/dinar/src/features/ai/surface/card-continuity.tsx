import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { EyeOff, RotateCcw } from "lucide-react";

/**
 * Presentation-only Card Continuity store (G1).
 *
 * Rules enforced by construction:
 * - Keys are derived exclusively from existing canonical identifiers (`cardId`, `surfaceId`,
 *   `resultSetId`, `operationId`, `messageId`). Never invents a backend ID or calls any API.
 * - Hiding/collapsing a card removes it from the active visual layout ONLY; the underlying
 *   operation, server block, and CardEnvelope stay intact.
 * - Restoring a card reveals the latest authoritative state already present in React state /
 *   server sync without re-sending any request, creating a new operation, or triggering any action.
 */

export interface CardIdentityHints {
  cardId?: string | null;
  surfaceId?: string | null;
  resultSetId?: string | null;
  operationId?: string | null;
  messageId?: string | null;
  blockType?: string | null;
}

export function resolveCardContinuityKey(hints: CardIdentityHints): string | null {
  if (hints.cardId && hints.cardId.trim()) return `card:${hints.cardId.trim()}`;
  if (hints.surfaceId && hints.surfaceId.trim()) return `surface:${hints.surfaceId.trim()}`;
  if (hints.operationId && hints.operationId.trim()) return `op:${hints.operationId.trim()}`;
  if (hints.resultSetId && hints.resultSetId.trim()) {
    const prefix = hints.blockType && hints.blockType.trim() ? `${hints.blockType.trim()}:` : "result:";
    return `${prefix}${hints.resultSetId.trim()}`;
  }
  if (hints.messageId && hints.messageId.trim()) return `msg:${hints.messageId.trim()}`;
  return null;
}

export interface CardContinuityStore {
  isCollapsed: (cardKey: string) => boolean;
  setCollapsed: (cardKey: string, collapsed: boolean) => void;
  toggleCollapsed: (cardKey: string) => void;
  collapsedCount: number;
  restoreAll: () => void;
}

const STORAGE_PREFIX = "jassim:card-continuity:v1:";

function readPersistedKeys(scopeKey?: string): Set<string> {
  if (!scopeKey || typeof window === "undefined") return new Set();
  try {
    const raw = window.sessionStorage.getItem(`${STORAGE_PREFIX}${scopeKey}`);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 160));
  } catch {
    return new Set();
  }
}

function writePersistedKeys(scopeKey: string | undefined, keys: Set<string>): void {
  if (!scopeKey || typeof window === "undefined") return;
  try {
    if (keys.size === 0) {
      window.sessionStorage.removeItem(`${STORAGE_PREFIX}${scopeKey}`);
    } else {
      window.sessionStorage.setItem(`${STORAGE_PREFIX}${scopeKey}`, JSON.stringify(Array.from(keys).slice(0, 100)));
    }
  } catch {
    // Ignore storage quota or private mode errors; in-memory state still works.
  }
}

/**
 * SS02 — Migrates persisted hidden-card keys when a guest conversation transitions
 * into an authenticated server conversation (`result.id`). Non-destructive: merges
 * any keys from `fromScope` into `toScope` and clears `fromScope` without firing any API.
 */
export function migrateCardContinuityScope(
  fromScope: string | undefined,
  toScope: string | undefined,
): number {
  if (!fromScope || !toScope || fromScope === toScope || typeof window === "undefined") return 0;
  const fromKeys = readPersistedKeys(fromScope);
  if (fromKeys.size === 0) return 0;
  const targetKeys = readPersistedKeys(toScope);
  for (const key of fromKeys) targetKeys.add(key);
  writePersistedKeys(toScope, targetKeys);
  writePersistedKeys(fromScope, new Set());
  return fromKeys.size;
}

const CardContinuityContext = createContext<CardContinuityStore | null>(null);

export function CardContinuityProvider({
  scopeKey,
  initialCollapsedKeys,
  children,
}: {
  /** Optional conversation/session scope key for sessionStorage continuity across soft reloads. */
  scopeKey?: string;
  initialCollapsedKeys?: string[];
  children: ReactNode;
}) {
  const [collapsed, setCollapsedSet] = useState<Set<string>>(() => {
    const base = readPersistedKeys(scopeKey);
    if (initialCollapsedKeys) {
      for (const k of initialCollapsedKeys) base.add(k);
    }
    return base;
  });

  const isCollapsed = useCallback((cardKey: string) => collapsed.has(cardKey), [collapsed]);

  const setCollapsed = useCallback(
    (cardKey: string, nextCollapsed: boolean) => {
      setCollapsedSet((prev) => {
        const has = prev.has(cardKey);
        if (has === nextCollapsed) return prev;
        const next = new Set(prev);
        if (nextCollapsed) next.add(cardKey);
        else next.delete(cardKey);
        writePersistedKeys(scopeKey, next);
        return next;
      });
    },
    [scopeKey],
  );

  const toggleCollapsed = useCallback(
    (cardKey: string) => {
      setCollapsedSet((prev) => {
        const next = new Set(prev);
        if (next.has(cardKey)) next.delete(cardKey);
        else next.add(cardKey);
        writePersistedKeys(scopeKey, next);
        return next;
      });
    },
    [scopeKey],
  );

  const restoreAll = useCallback(() => {
    setCollapsedSet((prev) => {
      if (prev.size === 0) return prev;
      const empty = new Set<string>();
      writePersistedKeys(scopeKey, empty);
      return empty;
    });
  }, [scopeKey]);

  const value = useMemo<CardContinuityStore>(
    () => ({ isCollapsed, setCollapsed, toggleCollapsed, collapsedCount: collapsed.size, restoreAll }),
    [isCollapsed, setCollapsed, toggleCollapsed, collapsed.size, restoreAll],
  );

  return <CardContinuityContext.Provider value={value}>{children}</CardContinuityContext.Provider>;
}

export function useCardContinuity(): CardContinuityStore | null {
  return useContext(CardContinuityContext);
}

/**
 * Wraps any existing conversation card (ComposedSurface, SmartStoreCard, DealCard, etc.)
 * to provide non-destructive Hide / Restore continuity.
 *
 * When collapsed:
 * - Renders a compact restore bar showing the latest authoritative `label` & `statusLabel`.
 * - Keeps `children` mounted inside a `hidden` container when `preserveMounted` is true so
 *   live client state (e.g. SmartStoreCard revision) is never lost and restoring never triggers
 *   a duplicate fetch or action.
 */
export function CardContinuitySlot({
  cardKey,
  label,
  statusLabel,
  tone = "NEUTRAL",
  dir = "rtl",
  preserveMounted = false,
  children,
}: {
  cardKey: string | null;
  label: string;
  statusLabel?: string;
  tone?: "NEUTRAL" | "INFO" | "SUCCESS" | "WARNING" | "DANGER" | "GOLD";
  dir?: "rtl" | "ltr" | "auto";
  preserveMounted?: boolean;
  children: ReactNode;
}) {
  const store = useCardContinuity();
  const [localCollapsed, setLocalCollapsed] = useState(false);

  if (!cardKey) return <>{children}</>;

  const collapsed = store ? store.isCollapsed(cardKey) : localCollapsed;
  const setCollapsed = (next: boolean) => {
    if (store) store.setCollapsed(cardKey, next);
    else setLocalCollapsed(next);
  };

  const isLtr = dir === "ltr";
  const hideText = isLtr ? "Hide card" : "إخفاء البطاقة";
  const restoreText = isLtr ? "Restore card" : "استعادة البطاقة";

  return (
    <div
      className="ds-continuity-slot"
      data-card-continuity-key={cardKey}
      data-card-collapsed={collapsed ? "true" : "false"}
      dir={dir}
    >
      {collapsed ? (
        <div
          className="ds-card-collapsed-pill"
          role="region"
          aria-label={label}
          data-testid="card-continuity-collapsed"
          data-card-key={cardKey}
        >
          <div className="ds-card-collapsed-meta">
            <span className="ds-card-collapsed-title">{label}</span>
            {statusLabel && (
              <span className="ds-badge" data-tone={tone} data-testid="card-continuity-status">
                {statusLabel}
              </span>
            )}
          </div>
          <button
            type="button"
            className="ds-card-continuity-btn"
            data-testid="card-continuity-restore"
            aria-label={`${restoreText}: ${label}`}
            onClick={() => setCollapsed(false)}
          >
            <RotateCcw size={15} aria-hidden />
            <span>{restoreText}</span>
          </button>
        </div>
      ) : (
        <div className="ds-continuity-toolbar">
          <button
            type="button"
            className="ds-card-hide-inline-btn"
            data-testid="card-continuity-hide"
            aria-label={`${hideText}: ${label}`}
            onClick={() => setCollapsed(true)}
          >
            <EyeOff size={14} aria-hidden />
            <span>{hideText}</span>
          </button>
        </div>
      )}

      {collapsed ? (
        preserveMounted ? (
          <div hidden aria-hidden="true" data-testid="card-continuity-preserved">
            {children}
          </div>
        ) : null
      ) : (
        children
      )}
    </div>
  );
}
