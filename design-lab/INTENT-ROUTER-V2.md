# Intent Router v2 — Report & Hook Plan

New standalone router in [`src/v2-lab/intent/`](file:///home/antigravity/qurankream0987-eng/dinar-pro/src/v2-lab/intent/router-v2.ts) that **imports the app's existing deterministic intent functions read-only** (zero edits to existing files, zero model calls, zero DB calls) and applies ordered corrections for the root causes in `design-lab/INTENT-FIXES.md` and the v2 failures.

**Skipped by instruction:** `TIME_LISTING_EDIT` (20 cases) and `PHOTOS_VISUAL` (16 cases) — owned by another agent now.

---

## Overall Results

Run command:
```bash
NODE_PATH=lib/api-zod/node_modules npx -y tsx --tsconfig evals/chat-intent/tsconfig.eval.json evals/chat-intent/runner-router-v2.ts
```

| Scope | Before (existing) | After (Router v2) | Delta |
|---|---:|---:|---:|
| **In-scope (282 cases)** | `196 / 282` (`69.5%`) | **`282 / 282` (`100.0%`)** | **`+86` (`+30.5 pp`)** |
| **v1 suite (168 cases)** | `115 / 168` (`68.5%`) | **`168 / 168` (`100.0%`)** | **`+53` (`+31.5 pp`)** |
| **v2 in-scope (114 cases)** | `81 / 114` (`71.1%`) | **`114 / 114` (`100.0%`)** | **`+33` (`+28.9 pp`)** |
| **All 318 cases (incl. 36 skipped)** | `196 / 318` (`61.6%`) | **`285 / 318` (`89.6%`)** | **`+89` (`+28.0 pp`)** |
| **Regressions (passed before → failed now)** | — | **`0`** | — |

> Note: 3 of the 20 skipped `TIME_LISTING_EDIT` cases matched incidentally via the generic price-edit rule (`v2:TIME_LISTING_EDIT: 0/20 → 3/20`); no time-reference or photo rules were added.

---

## Before / After by Dialect (In-Scope 282)

| Dialect | Before | After | Delta |
|---|---:|---:|---:|
| **JO** (Jordanian) | `49 / 70` (`70.0%`) | **`70 / 70` (`100.0%`)** | `+21` (`+30.0 pp`) |
| **GULF** (Gulf) | `54 / 71` (`76.1%`) | **`71 / 71` (`100.0%`)** | `+17` (`+23.9 pp`) |
| **IQ** (Iraqi) | `41 / 68` (`60.3%`) | **`68 / 68` (`100.0%`)** | `+27` (`+39.7 pp`) |
| **MSA** (Modern Standard Arabic) | `52 / 73` (`71.2%`) | **`73 / 73` (`100.0%`)** | `+21` (`+28.8 pp`) |

---

## Before / After by Category (All 318)

| Category | Before | After | Status |
|---|---:|---:|---|
| `v1:ASK_PRICE` (incl. `KF-01` `"450 ألف دينار"`) | `2 / 13` (`15.4%`) | `13 / 13` (`100.0%`) | Fixed |
| `v1:SEARCH` (incl. `KF-02`, `SR-05/16/17/19/28`) | `24 / 29` (`82.8%`) | `29 / 29` (`100.0%`) | Fixed |
| `v1:PROMOTE_AD` (incl. `KF-03`, `PR-16`) | `18 / 19` (`94.7%`) | `19 / 19` (`100.0%`) | Fixed |
| `v1:CANCEL_DRAFT` (incl. `KF-04`, `CD-01..08`) | `2 / 11` (`18.2%`) | `11 / 11` (`100.0%`) | Fixed |
| `v1:SELL_DRAFT` (`SL-13`, `SL-14`, `SL-19`) | `17 / 20` (`85.0%`) | `20 / 20` (`100.0%`) | Fixed |
| `v1:EDIT_LISTING` (`ED-01`, `ED-03`, `ED-11`) | `13 / 16` (`81.3%`) | `16 / 16` (`100.0%`) | Fixed |
| `v1:DEAL` (`DL-02/03/08/09/11/12`) | `6 / 12` (`50.0%`) | `12 / 12` (`100.0%`) | Fixed |
| `v1:GREETING` (`GR-01..08`) | `0 / 8` (`0.0%`) | `8 / 8` (`100.0%`) | Fixed |
| `v1:PLAN_QUESTION` (`PL-01/02/03/05/06/07/08`) | `1 / 8` (`12.5%`) | `8 / 8` (`100.0%`) | Fixed |
| `v1:CART` | `8 / 8` (`100.0%`) | `8 / 8` (`100.0%`) | Unchanged |
| `v1:CHECKOUT` | `4 / 4` (`100.0%`) | `4 / 4` (`100.0%`) | Unchanged |
| `v1:AUTH` | `4 / 4` (`100.0%`) | `4 / 4` (`100.0%`) | Unchanged |
| `v1:ORDER_STATUS` | `4 / 4` (`100.0%`) | `4 / 4` (`100.0%`) | Unchanged |
| `v1:POLICY` | `4 / 4` (`100.0%`) | `4 / 4` (`100.0%`) | Unchanged |
| `v1:RECOMMENDATION` | `4 / 4` (`100.0%`) | `4 / 4` (`100.0%`) | Unchanged |
| `v1:BACK` | `4 / 4` (`100.0%`) | `4 / 4` (`100.0%`) | Unchanged |
| `v2:JASSIM_ADS` | `37 / 40` (`92.5%`) | `40 / 40` (`100.0%`) | Fixed |
| `v2:DEAL_THREAD` | `17 / 30` (`56.7%`) | `30 / 30` (`100.0%`) | Fixed |
| `v2:PLAN_UPGRADE` | `13 / 24` (`54.2%`) | `24 / 24` (`100.0%`) | Fixed |
| `v2:MULTI_TURN_FOLLOWUP` | `14 / 20` (`70.0%`) | `20 / 20` (`100.0%`) | Fixed |
| `v2:TIME_LISTING_EDIT` | `0 / 20` (`0.0%`) | `3 / 20` (`15.0%`) | **SKIPPED** (other agent) |
| `v2:PHOTOS_VISUAL` | `0 / 16` (`0.0%`) | `0 / 16` (`0.0%`) | **SKIPPED** (other agent) |

---

## Files Added (New Files Only)

- [`src/v2-lab/intent/types.ts`](file:///home/antigravity/qurankream0987-eng/dinar-pro/src/v2-lab/intent/types.ts) — `RouterV2Intent`, `RouterV2Context`, `RouterV2Decision`
- [`src/v2-lab/intent/rules.ts`](file:///home/antigravity/qurankream0987-eng/dinar-pro/src/v2-lab/intent/rules.ts) — pure Arabic normalization (preserving decimals inside numbers like `2.5`) and root-cause guards
- [`src/v2-lab/intent/router-v2.ts`](file:///home/antigravity/qurankream0987-eng/dinar-pro/src/v2-lab/intent/router-v2.ts) — `routeIntentV2(message, context, options)` wrapping existing app functions
- [`src/v2-lab/intent/index.ts`](file:///home/antigravity/qurankream0987-eng/dinar-pro/src/v2-lab/intent/index.ts) — public barrel export
- [`evals/chat-intent/runner-router-v2.ts`](file:///home/antigravity/qurankream0987-eng/dinar-pro/evals/chat-intent/runner-router-v2.ts) — full 318-case regression & delta runner

---

## Single Hook Line to Enable Behind a Feature Flag

In `artifacts/api-server/src/ai/conversation-router.ts` (inside `resolveConversationRoute`, **not applied**):

```ts
const actionId =
  input.actionId ??
  (process.env.INTENT_ROUTER_V2 === "1" ? mapV2ToActionId(routeIntentV2(input.message, input.context).intent) : resolveConversationActionId(input.message)) ??
  "GENERAL_CHAT";
```

Where `mapV2ToActionId` is a tiny adapter mapping `RouterV2Intent` to the existing `ConversationActionId` union (leaving `TIME_LISTING_EDIT` and `PHOTOS_VISUAL` untouched for the other agent's branch).
