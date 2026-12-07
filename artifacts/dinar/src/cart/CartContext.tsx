import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  addCartEntry,
  getCartTotalMinor,
  getCartUnitCount,
  lineKeyOf,
  setCartEntryQuantity,
  updateCartAvailability,
  type CartEntry,
  type CartResult,
} from "./cart-domain";
import { api, useAccount } from "../account/Account";

type CartContextValue = {
  items: CartEntry[];
  loading: boolean;
  error: string;
  retry: () => void;
  refreshFromServer: () => Promise<void>;
  totalMinor: number;
  unitCount: number;
  add: (entry: CartEntry, quantity: number) => CartResult;
  addPersisted: (entry: CartEntry, quantity: number) => Promise<CartResult>;
  /** By line key (lineKeyOf): the listing id for a line without options. */
  setQuantity: (lineKey: string, quantity: number) => CartResult;
  remove: (lineKey: string) => void;
  clear: () => void;
  updateAvailability: (
    listingId: string,
    availableQuantity: number | null,
  ) => void;
};

const CartContext = createContext<CartContextValue | null>(null);
const cartActorHeaders = (userId?: string): Record<string, string> => userId ? { "X-Dinar-Cart-Actor": userId } : {};

const SIGN_IN_FIRST: CartResult = { ok: false, message: "سجّل الدخول وانتظر تحميل سلتك أولًا." } as CartResult;
/** The cart before the account-scoped cart has reported its first value: empty and inert. */
const INERT_CART: CartContextValue = {
  items: [],
  loading: false,
  error: "",
  retry: () => undefined,
  refreshFromServer: async () => undefined,
  totalMinor: 0,
  unitCount: 0,
  add: () => SIGN_IN_FIRST,
  addPersisted: async () => SIGN_IN_FIRST,
  setQuantity: () => SIGN_IN_FIRST,
  remove: () => undefined,
  clear: () => undefined,
  updateAvailability: () => undefined,
};

/**
 * The cart state is reset for every account and market by remounting ScopedCart (its key), but the
 * application is NOT its child: keying the app itself remounted every page when the account finished
 * loading, which wiped text typed into the conversation during the first second (G-18A).
 */
export function CartProvider({ children }: { children: ReactNode }) {
  const { user } = useAccount();
  const [value, setValue] = useState<CartContextValue>(INERT_CART);
  return (
    <CartContext.Provider value={value}>
      <ScopedCart key={`${user?.id ?? "guest"}:${user?.activeMarketId ?? "KW"}`} onValue={setValue} />
      {children}
    </CartContext.Provider>
  );
}
function ScopedCart({ onValue }: { onValue: (value: CartContextValue) => void }) {
  const { user } = useAccount();
  const [items, setItems] = useState<CartEntry[]>([]);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState("");
  const saved = useRef("[]");
  const queue = useRef(Promise.resolve());
  useEffect(() => {
    let live = true;
    if (!user) return;
    api("/cart", "GET", undefined, cartActorHeaders(user?.id))
      .then((data) => {
        if (live) {
          saved.current = JSON.stringify(data);
          itemsRef.current = data;
          setItems(data);
          setReady(true);
        }
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, []);
  const itemsRef = useRef(items);

  useEffect(() => {
    itemsRef.current = items;
    if (!ready || !user || saved.current === JSON.stringify(items)) return;
    const snapshot = JSON.stringify(items);
    saved.current = snapshot;
    queue.current = queue.current
      .then(() =>
        api("/cart", "PUT", {
          marketId: user.activeMarketId,
          items: JSON.parse(snapshot),
        }, cartActorHeaders(user?.id)),
      )
      .then(() => {
        setError("");
      })
      .catch((e) => {
        setError(
          "لم نتمكن من حفظ تغييرات السلة. تحقق من اتصالك ثم أعد تحميل الصفحة.",
        );
      });
  }, [items, ready, user]);

  const add = useCallback(
    (entry: CartEntry, quantity: number) => {
      if (!user || !ready)
        return {
          ok: false as const,
          message: "سجّل الدخول وانتظر تحميل سلتك أولًا.",
        };
      const result = addCartEntry(itemsRef.current, entry, quantity);
      if (result.ok) {
        itemsRef.current = result.items;
        setItems(result.items);
      }
      return result;
    },
    [user, ready],
  );

  // Conversation actions acknowledge only a server-confirmed write, using the shared cart API.
  const addPersisted = useCallback(
    async (entry: CartEntry, quantity: number): Promise<CartResult> => {
      if (!user || !ready)
        return { ok: false, message: "سجّل الدخول وانتظر تحميل السلة أولًا." };
      let result: CartResult = { ok: false, message: "تعذر حفظ السلة." };
      queue.current = queue.current.then(async () => {
        result = addCartEntry(itemsRef.current, entry, quantity);
        if (!result.ok) return;
        try {
          const fresh = await api("/cart", "PUT", {
            marketId: user.activeMarketId,
            items: result.items,
          }, cartActorHeaders(user?.id));
          const items = Array.isArray(fresh) ? fresh : await api("/cart", "GET", undefined, cartActorHeaders(user?.id));
          saved.current = JSON.stringify(items);
          itemsRef.current = items;
          setItems(items);
          setError("");
          result = { ok: true, items };
        } catch (cause) {
          result = {
            ok: false,
            message: cause instanceof Error ? cause.message : "تعذر حفظ السلة.",
          };
        }
      });
      await queue.current;
      return result;
    },
    [user, ready],
  );

  const refreshFromServer = useCallback(async () => {
    if (!user) return;
    try {
      const data = await api("/cart", "GET", undefined, cartActorHeaders(user?.id));
      const next = Array.isArray(data) ? data : [];
      saved.current = JSON.stringify(next);
      itemsRef.current = next;
      setItems(next);
      setReady(true);
      setError("");
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : "تعذر تحديث السلة من الخادم.",
      );
    }
  }, [user]);

  const setQuantity = useCallback((lineKey: string, quantity: number) => {
    const result = setCartEntryQuantity(itemsRef.current, lineKey, quantity);
    if (result.ok) {
      itemsRef.current = result.items;
      setItems(result.items);
    }
    return result;
  }, []);

  const remove = useCallback((lineKey: string) => {
    const next = itemsRef.current.filter(
      (item) => lineKeyOf(item) !== lineKey,
    );
    itemsRef.current = next;
    setItems(next);
  }, []);

  const clear = useCallback(() => {
    itemsRef.current = [];
    setItems([]);
  }, []);

  const refreshAvailability = useCallback(
    (listingId: string, availableQuantity: number | null) => {
      const next = updateCartAvailability(
        itemsRef.current,
        listingId,
        availableQuantity,
      );
      itemsRef.current = next;
      setItems(next);
    },
    [],
  );

  const value = useMemo<CartContextValue>(
    () => ({
      items,
      loading: !!user && !ready && !error,
      error,
      retry: () => {
        setError("");
        if (!ready) {
          api("/cart", "GET", undefined, cartActorHeaders(user?.id))
            .then((data) => {
              saved.current = JSON.stringify(data);
              itemsRef.current = data;
              setItems(data);
              setReady(true);
            })
            .catch((e) => setError(e.message));
        } else {
          queue.current = queue.current
            .then(() =>
              api("/cart", "PUT", {
                marketId: user!.activeMarketId,
                items: itemsRef.current,
              }, cartActorHeaders(user?.id)),
            )
            .then(() => {
              setError("");
            })
            .catch(() => setError("تعذر حفظ السلة. حاول مرة أخرى."));
        }
      },
      totalMinor: getCartTotalMinor(items),
      unitCount: getCartUnitCount(items),
      add,
      addPersisted,
      refreshFromServer,
      setQuantity,
      remove,
      clear,
      updateAvailability: refreshAvailability,
    }),
    [
      items,
      add,
      addPersisted,
      setQuantity,
      remove,
      clear,
      refreshAvailability,
      ready,
      error,
      user,
    ],
  );

  useLayoutEffect(() => onValue(value), [onValue, value]);
  return (
    <>
      {error && (
        <div
          role="alert"
          className="fixed inset-x-3 top-[calc(var(--topbar-h)+8px)] z-[var(--z-toast)] mx-auto max-w-md rounded-lg bg-destructive px-4 py-3 text-sm font-semibold text-destructive-foreground shadow-lg"
        >
          {error}
        </div>
      )}
    </>
  );
}

export function useCart(): CartContextValue {
  const cart = useContext(CartContext);
  if (!cart) throw new Error("useCart must be used within CartProvider");
  return cart;
}
