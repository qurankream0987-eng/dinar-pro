# Google work reuse ledger (RC1)

Branch: `claude/rc1-intelligence-sellbuy`. Updated with every task that touches Google's work.
Classes: Reuse · Integrate · Complete · Improve · Replace.

| Google work | Where | Class | What happened | Proof |
|---|---|---|---|---|
| G1 unified card shell, card continuity | `surface/UnifiedCardShell.tsx`, `surface/card-continuity.tsx` | Reuse | Kept; continuity slot wraps server blocks and the smart store card | 141/141 frontend tests, tsc 0 |
| G1 model-text cards closed | `LiveInteractiveCards.tsx` | Improve | The approved 1A-3 rule kept (connect-url card stays, others shown as plain code); G1.6 test adjusted to check that rule | `g1-unified-card-shell.test.tsx` G1.6 |
| G2 smart cards and options | `surface/SmartCards.tsx` | Reuse | Kept as is | frontend tests |
| G3 streaming UX | `stream-ux.ts`, `StreamStatusBanner.tsx` | Integrate | Kept; server still sends one delta. Wired to real streaming in P1 | pending P1 |
| G4 deal and agreement cards | `DealCardPanel.tsx`, `deal-card-stages.ts`, `agreement-diff.ts` | Integrate | Kept; to be bound to the consolidated agreement in P2 | pending P2 |
| G5 Arabic glossary and copy | copy files | Reuse | Kept | frontend tests |
| g-ux-02 search compare drawer | `SearchCompareDrawer.tsx` | Improve | Review fix: source badge only when the server states it | `ss01`, G-UX-02.5 |
| g-ux-03 store builder preview | `StoreBuilderPreviewCard.tsx` | Improve | Review fix: no bare «تأكيد» publish, counts and status from the server | SS01.2–SS01.4, 20/20 viewports |
| g-ux-05 performance (lazy loading) | `ConversationContent.tsx`, `Ai.tsx`, `MarketSelector.tsx` → `MarketSheetDialog.tsx` | Reuse | Kept; base-branch changes moved into Google's split files during the merge | build OK |
| Smart-store theme scope and domain blueprints | `StoreThemeScope.tsx`, `domain-blueprints.ts` | Reuse | Merged with the card engine's stage and sizes in `SmartStoreCardView.tsx` | tsc 0, tests |
| Smart-store composers (dev preview) | `pages/dev/SmartStorePreview.tsx` | — | Stays a development preview, not shown as a product feature (stores are a later wave) | — |
| (existing) bounded read loop | `ai/smart-turn.ts` (`modelToolLoopLimits`) | Reuse | P1 item 1: the loop is already wired into the unified conversation (max 3 reads, timeouts, duplicate block, resume, writes only as prepared reviews). Nothing rebuilt. Routing default stays LEGACY; a SHADOW→MODEL_FIRST trial on qa-lab needs owner approval | multistep-intelligence 7/7, model-native-routing 17/17, ai-foundation-02 13/13, bounded-multistep 3/3 |
| AI-04 read-only agent loop | `ai/read-only-agent-loop.ts` | Excluded | A second orchestrator with different tool names (`search_listings`…) beside the wired loop; wiring it would split the conversation into two brains | — |
| AI-05 hybrid search (RRF + pgvector) | `ai/hybrid-search.ts` | Deferred | Needs a paid embedding provider and a pgvector migration (no paid services, no new migrations without approval). Existing lexical index stays | — |
| (existing) card contract and illustration pattern | `surface-composition.ts`, `card-presentation.ts`, `ComposedSurfaceView` | Complete | P1 item 3: plan and calculation cards added on the same contract and renderer; no new card type or component. The server computes the total, and only from numbers the user wrote | `plan-calculation-cards` 4/4, `ai-provider` R3 48/48, `p1-plan-calculation-cards` 2/2 (frontend 143/143) |
| (existing) B3 operation state | `ai/operation-state.ts` | Complete | P1 item 4: open buyer–seller deals added (listing title, role, stage from order → negotiation → thread, last activity; at most 3, within the 700-character budget; no names or contact details). Reopening a past thread by description is P2 | `next-g2-inquiry` P1-RECALL (18/18), continuity 12/12, compression 5/5, memory-adversarial 42/42 |
| (existing) seller listing management review | `ai/seller-management.ts`, `lib/listing-management.ts`, `OfferDetails.tsx`, `OrderSettlementCard.tsx` | Complete | P2 item 1: seller consent to show phone/WhatsApp added as one more reviewed field change («أظهر رقمي للمشترين» → review → «أكد»), stored on the listing (no migration: 0085 not needed), shown only to signed-in buyers on the product page with a verified/unverified label; never to guests, search or the model. The order contact now releases the seller's number only when the seller chose one for buyers. Unverified account numbers may be published (phone policy) | `seller-contact-consent` 8/8, `order-settlement` 3/3, `g2-smart-conversation` 92/92 (CONTACT-02 updated to the new policy), frontend 146/146 |

Estimated saving so far: the card shell, continuity, streaming banner, deal-card stages and agreement
diff would otherwise be written in P1–P2; rough estimate 4–6 working days. Recorded as an estimate only.
