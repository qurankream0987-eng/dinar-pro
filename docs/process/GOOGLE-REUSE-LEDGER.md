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

Estimated saving so far: the card shell, continuity, streaming banner, deal-card stages and agreement
diff would otherwise be written in P1–P2; rough estimate 4–6 working days. Recorded as an estimate only.
