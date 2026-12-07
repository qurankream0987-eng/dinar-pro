import { AsyncLocalStorage } from "node:async_hooks";

/**
 * G-06 — explicit user Stop. A network drop never cancels a turn (the answer is kept and found on
 * return, DS-12); only an authenticated stop request for the caller's own in-flight turn aborts it.
 */
export class TurnCancelledError extends Error {
  constructor() {
    super("The user stopped this turn.");
    this.name = "TurnCancelledError";
  }
}

const signalStore = new AsyncLocalStorage<AbortSignal>();
const active = new Map<string, { actorId: string; conversationId: string; controller: AbortController }>();

export function currentTurnSignal(): AbortSignal | undefined {
  return signalStore.getStore();
}

export function throwIfTurnCancelled(): void {
  if (signalStore.getStore()?.aborted) throw new TurnCancelledError();
}

/** Runs one turn as cancellable by its owner; the registration ends with the turn. */
export async function runCancellableTurn<T>(
  key: { turnId: string; actorId: string; conversationId: string },
  run: () => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  active.set(key.turnId, { actorId: key.actorId, conversationId: key.conversationId, controller });
  try {
    return await signalStore.run(controller.signal, run);
  } finally {
    if (active.get(key.turnId)?.controller === controller) active.delete(key.turnId);
  }
}

/** True only when the caller owns this in-flight turn in this conversation and it was stopped now. */
export function cancelTurn(key: { turnId: string; actorId: string; conversationId: string }): boolean {
  const entry = active.get(key.turnId);
  if (!entry || entry.actorId !== key.actorId || entry.conversationId !== key.conversationId) return false;
  if (entry.controller.signal.aborted) return false;
  entry.controller.abort();
  return true;
}
