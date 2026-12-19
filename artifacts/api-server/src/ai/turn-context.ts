/**
 * The conversation turn a piece of work belongs to (R3D). The turn route runs each turn inside
 * runInTurn; the action ledger stamps the rows a turn opens or settles with its id, so a turn's
 * receipts are exactly its own — never another request's concurrent outcome.
 *
 * A turn may also carry the card the user had in view (decoded from the card's opaque reference
 * token). It is only a claim from the client until resolveReference checks it against the
 * conversation, market, actor and the stored result set; only a checked reference is used to
 * resolve «الثاني» or to attribute an action to its source card.
 */
import { AsyncLocalStorage } from "node:async_hooks";

export type TurnSurfaceReference = {
  resultSetId: string;
  surfaceId: string;
  /** Set by resolveReference once the result set is checked; the resources the card shows. */
  verified?: { resourceIds: readonly string[] };
};

const turns = new AsyncLocalStorage<{ turnId: string; surface?: TurnSurfaceReference }>();

export function runInTurn<T>(turnId: string, work: () => Promise<T>, options?: { surface?: TurnSurfaceReference }): Promise<T> {
  return turns.run({ turnId, ...(options?.surface ? { surface: { ...options.surface } } : {}) }, work);
}

export function currentTurnId(): string | undefined {
  return turns.getStore()?.turnId;
}

/** The card reference this turn carries, checked or not; undefined outside a turn or without one. */
export function currentTurnSurface(): TurnSurfaceReference | undefined {
  return turns.getStore()?.surface;
}
