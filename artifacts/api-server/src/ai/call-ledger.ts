/**
 * How many model calls one turn made before its reply was sent, for the turn's own log line (audit
 * 2027-01-02: a reply that used no model left no trace, so savings could not be measured).
 * Counts and tool names only, never words. What each call cost is logged where it is settled (ai-spend.ts).
 */
import { AsyncLocalStorage } from "node:async_hooks";

type Ledger = { calls: number; kinds: Set<string> };
const store = new AsyncLocalStorage<Ledger>();

/** Starts a count for the rest of this request. */
export const startCallLedger = () => store.enterWith({ calls: 0, kinds: new Set() });

/** `kind` is the tool the model was asked to answer with, which says what the call was for. */
export function noteModelCall(kind: string | undefined): void {
  const ledger = store.getStore();
  if (!ledger) return;
  ledger.calls += 1;
  ledger.kinds.add(kind ?? "UNKNOWN");
}

export function callLedgerFields(): { modelCalls: number; modelCallKinds?: string[] } {
  const ledger = store.getStore();
  return { modelCalls: ledger?.calls ?? 0, ...(ledger?.calls ? { modelCallKinds: [...ledger.kinds].sort() } : {}) };
}
