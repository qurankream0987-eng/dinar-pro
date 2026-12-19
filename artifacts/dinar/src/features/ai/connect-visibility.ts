/**
 * Owner decision (Dec 19): Jassim Connect stays hidden before launch. A Connect workflow payload
 * that still reaches the chat (an old stored card, or an unexpected one) is not drawn. The card's
 * code is kept; flip this only with the owner's approval.
 */
export const CONNECT_WORKFLOW_CARD_VISIBLE: boolean = false;

export function workflowCardVisible(payload: { connectWorkflow?: unknown } | undefined): boolean {
  return CONNECT_WORKFLOW_CARD_VISIBLE && payload?.connectWorkflow !== undefined && payload.connectWorkflow !== null;
}
