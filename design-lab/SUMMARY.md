# V2 Lab — Summary Report (`antigravity/v2-lab`)

- **Base branch:** `claude/jassim-ads-phase1-integration` (read-only, untouched)
- **Working branch:** `antigravity/v2-lab`
- **Existing files modified / renamed / deleted:** **0**
- **New npm packages:** **0**
- **External API / model / DB / acceptance server calls:** **0**

---

## Track 1 — 3D Glass Cards (`src/v2-lab/cards/`)

Rebuilt all 6 chat card families as standalone Apple-quality glassmorphism components using `framer-motion` only (no `three.js`):

| New Component | Matches Existing Card | Props Preserved |
|---|---|---|
| `src/v2-lab/cards/ProductCard.tsx` | `artifacts/dinar/src/features/ai/surface/SmartCards.tsx` (`ProductCard`) | `ProductCardProps` |
| `src/v2-lab/cards/OfferResultCard.tsx` | `artifacts/dinar/src/features/OfferCard.tsx` (`OfferCard`) | `offer`, `eager`, `onOpen`, `conversational`, `isBDinar` |
| `src/v2-lab/cards/AdCard.tsx` | `artifacts/dinar/src/features/ai/JassimGoSellCard.tsx` (`JassimGoSellCard`) | `JassimGoSellCardProps` |
| `src/v2-lab/cards/DealCard.tsx` | `artifacts/dinar/src/features/ai/DealCardPanel.tsx` (`DealCardPanel`) | `card`, `active`, `onSend`, `dir` |
| `src/v2-lab/cards/PlanCard.tsx` | `artifacts/dinar/src/features/ai/PlanRecommendationCard.tsx` (`PlanRecommendationCard`) | `card`, `active`, `onSend` |
| `src/v2-lab/cards/UpgradeCard.tsx` | `artifacts/dinar/src/features/ai/UsageSidebarCard.tsx` (`UsageSidebarCard`) | `disabled`, `onOpenInChat`, `premiumTrialSelected`, `onUsePremiumTrial` (+ optional `overview`) |

Shared infrastructure:
- `src/v2-lab/cards/tokens.css` — Light & Dark CSS custom properties, mobile 60fps blur scaling (`12px` ≤ 640px, `18px` desktop), backdrop fallback, `prefers-reduced-motion: reduce`.
- `src/v2-lab/cards/GlassCard3D.tsx` — GPU-composited spring tilt on hover/drag + tracking specular glare (disabled under `prefers-reduced-motion`).
- `src/v2-lab/cards/Preview.tsx` — Standalone preview page showing all 6 cards with 100% synthetic data, Light/Dark toggle, and 375px Mobile / Desktop frame toggle.
- Accessibility: Arabic RTL first, WCAG AA contrast tokens, `44px+` tap targets (`--v2-tap-min: 44px`).

---

## Track 2 — Arabic Chat Understanding Evals (`evals/chat-intent/`)

Created **168** deterministic Arabic evaluation cases (`evals/chat-intent/dataset.ts`) across Jordanian (`JO`), Gulf (`GULF`), Iraqi (`IQ`), and Modern Standard Arabic (`MSA`), plus a zero-model runner (`evals/chat-intent/runner.ts`) that imports the app's existing functions directly.

### Headline Results (Run Against `claude/jassim-ads-phase1-integration`)

- **Total test cases:** `168`
- **Full pass rate (Intent + Entities):** **`115 / 168 (68.5%)`**
- **Intent-only pass rate:** **`115 / 168 (68.5%)`**
- **Entity extraction pass rate:** **`62 / 62 (100.0%)`**

### Known Failures Check

| ID | Message | Status | Actual Result & Finding |
|---|---|---|---|
| `KF-01` | `"450 ألف دينار"` | **FAIL (intent)** / **PASS (price)** | Price extracted accurately as **`450000`**. Intent is `UNKNOWN` (no standalone bare-price intent outside draft/negotiation context). |
| `KF-02` | `"اعرض لي أحدث العروض"` | **PASS** | Correctly classified as `SEARCH` via `hasExplicitMarketplaceSearchIntent` (not `SELL`). |
| `KF-03` | `"أريد أروّج إعلاني"` | **PASS (with collision warning)** | Classified as `PROMOTE_AD` via `promotionIntent:ACTION`, **but** `hasExplicitMarketplaceSearchIntent` also fired (`signals=[promo:ACTION,ads:OPEN,search]`). Fix documented in `INTEGRATION.md` §2.3. |
| `KF-04` | `"إلغاء المسودة"` | **FAIL** | Classified as `UNKNOWN` because `draft-actions.ts` `CANCEL` regex only matches bare `"الغاء"` / `"الغي"` without `"المسودة"`. Fix documented in `INTEGRATION.md` §2.1. |

### Pass Rate by Dialect

| Dialect | Full Pass | Rate |
|---|---|---|
| **GULF** | `34 / 42` | **81.0%** |
| **JO** (Jordanian) | `28 / 41` | **68.3%** |
| **MSA** | `30 / 45` | **66.7%** |
| **IQ** (Iraqi) | `23 / 40` | **57.5%** |

### Notable Pass Rates by Intent
- `100.0%`: `CART` (8/8), `CHECKOUT` (4/4), `AUTH` (4/4), `ORDER_STATUS` (4/4), `POLICY` (4/4), `RECOMMENDATION` (4/4), `BACK` (4/4)
- `94.7%`: `PROMOTE_AD` (18/19)
- `85.0%`: `SELL_DRAFT` (17/20)
- `82.8%`: `SEARCH` (24/29) — **bug found:** `"راويني شقق للبيع بالبصرة"` misrouted to `SELL_DRAFT` (`INTEGRATION.md` §2.2)
- `81.3%`: `EDIT_LISTING` (13/16)
- `50.0%`: `DEAL` (6/12)
- `18.2%`: `CANCEL_DRAFT` (2/11) — **bug found:** missing `"المسودة"` / `"كنسل"` (`INTEGRATION.md` §2.1)
- `15.4%`: `ASK_PRICE` (2/13)
- `12.5%`: `PLAN_QUESTION` (1/8) — catalog questions not covered by `isAiUsageQuestion` (`INTEGRATION.md` §2.5)
- `0.0%`: `GREETING` (0/8) — handled by model today, no deterministic greeting rule

---

## Track 3 — Standalone Memory Module (`src/v2-lab/memory/`)

Built a pure TypeScript, DB-agnostic memory engine with pluggable `MemoryStore` interface (`InMemoryStore` default), Arabic normalization, privacy/secret guards, and prompt-safe untrusted rendering.

- **Unit tests:** `npx -y tsx --test src/v2-lab/memory/memory-engine.test.ts` → **`9 / 9 PASS` (424ms)**
- Detailed comparison & plug-in guide: [MEMORY.md](./MEMORY.md)

---

## `INTEGRATION.md` Checklist (Not Applied)

1. Mount `CardsV2Preview` in dev routes & import `src/v2-lab/cards/tokens.css` (optional, Track 1).
2. Expand `CANCEL` regex in `artifacts/api-server/src/ai/draft-actions.ts` for `"إلغاء المسودة"` / `"كنسل"` (`KF-04`).
3. Guard `surfaceIntent()` against leading discovery verbs (`راويني`, `وريني`, etc.) before `/للبيع/` (`SR-17`).
4. Exclude promotion verbs (`اروج`, `ترويج`, `اسوق`, `تسويق`) from `hasExplicitMarketplaceSearchIntent()` (`KF-03` collision guard).
5. Add Jordanian `ورجيني` and Iraqi `أكو` / `عدكم` to `marketplace-intent.ts` (`SR-05`, `SR-16`, `SR-19`).
6. Add `isPlanCatalogQuestion()` sibling to `usage-intent.ts` (`PLAN_QUESTION` gap).
7. Route bare `PRICE` mentions (`KF-01`) when an active draft/negotiation exists.
8. Implement `DrizzleMemoryStore implements MemoryStore` behind `DINAR_V2_MEMORY=true` (Track 3).
