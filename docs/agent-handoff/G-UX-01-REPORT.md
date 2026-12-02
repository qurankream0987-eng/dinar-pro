# G-UX-01 — Unified Conversation Experience Report

- **Branch:** `google/g-ux-01-unified-conversation`
- **Base Branch / SHA:** `google/jassimai-smart-stores-implementation` @ `1d48e59c88b52e3d406eb8f2754464473c5dea91`
- **Scope:** Frontend Unified Conversation UX only (`0` backend/DB/payment/ads/dependency changes).

## Changes Implemented
1. **`artifacts/dinar/src/features/ai/conversation-scroll.ts` (New):** Pure deterministic scroll-anchor controller (`evaluateConversationScroll`, `isPinnedToBottom`) fixing the active-streaming upward-scroll snap bug (pauses auto-follow immediately when the reader scrolls up even while `scrollHeight` grows from streaming chunks).
2. **`artifacts/dinar/src/features/ai/ConversationStageSteps.tsx` (New):** Honest, accessible RTL/LTR stage progress indicator (`uploading`, `understanding`, `searching`, `verifying`, `offline`) showing real server-reported stages without exposing internal reasoning or claiming unconfirmed success.
3. **`artifacts/dinar/src/pages/Ai.tsx` (Modified):**
   - Wired `evaluateConversationScroll` into `handleConversationScroll`.
   - Wired `ConversationStageSteps` into the live `ai-typing` indicator (preserving `data-testid="ai-typing"` and `data-stage`).
   - Wired live `StreamStatusBanner` for offline (`!online`) and active turn verification (`verifyingActiveTurn`) states without duplicating operations.
   - Upgraded `button-return-to-latest` to show a clear «رد جديد» cue when streaming while scrolled up.
4. **`artifacts/dinar/test/g-ux-01-unified-conversation.test.tsx` (New):** 4 unit & component tests covering streaming upward-scroll preservation, bottom re-pinning, RTL/LTR stage clarity, and interrupted/offline recovery banners.

## Verification Evidence
- `tsc -p tsconfig.json --noEmit`: **PASSED (`0` errors)**
- 5 regression & performance suites (`g-ux-01`, `g3`, `g1`, `guest-handoff`, `history-render-performance`): **28/28 PASSED (`fail: 0`, `skipped: 0`)**; streaming isolation achieved **11.9× speedup** (`11.6s` vs `138.1s` for 40 deltas across 100 messages).
- **Protected Paths Audit:** `0` forbidden files touched.
- **No merge to `main`, no Production deploy.**
