# Commerce v2 — Integration Guide (Text Diffs Only)

No existing files were modified. Below are the exact diffs to plug `src/v2-lab/commerce/` into the app later behind `COMMERCE_V2=1`.

---

## 1. Feature-Flag Cart & Seller Orders Speech Routing
- **File:** `artifacts/api-server/src/ai/conversation-router.ts`
```diff
+import { isAddToCartSpeech, isSellerOrdersQuery } from "../../../src/v2-lab/commerce/index.ts";
+
 export function resolveConversationRoute(
   input: ConversationRouteInput,
 ): ConversationRouteDecision {
+  if (process.env.COMMERCE_V2 === "1") {
+    if (isAddToCartSpeech(input.message)) {
+      input = { ...input, actionId: "CART_VIEW" };
+    } else if (isSellerOrdersQuery(input.message)) {
+      input = { ...input, actionId: "ORDERS_VIEW" };
+    }
+  }
   const actionId =
     input.actionId ??
     resolveConversationActionId(input.message) ??
```

## 2. Store Only General Interest Categories (Privacy-First)
- **File:** `artifacts/api-server/src/ai/chat-handler.ts` (conceptual hook after saving turn)
```diff
+import {
+  createInterestProfile,
+  recordInterestFromMessage,
+} from "../../../src/v2-lab/commerce/index.ts";
+
+if (process.env.COMMERCE_V2 === "1" && userId) {
+  const current = await loadUserInterestProfile(userId) ?? createInterestProfile(userId);
+  const next = recordInterestFromMessage(current, userMessage, Date.now());
+  // Persists ONLY { category, score, updatedAt, disabled } — NEVER userMessage
+  if (next !== current) await saveUserInterestProfile(userId, next);
+}
```

## 3. Render Commerce v2 Glass Cards in Chat Feed
- **File:** `artifacts/dinar/src/features/ai/components/ChatCardRenderer.tsx` (behind `VITE_COMMERCE_V2 === "1"`)
```diff
+import {
+  InterestAdCard,
+  LiveCartCard,
+  PromoCarouselCard,
+  SellerOrdersCard,
+  SmartSuggestionCard,
+} from "../../../../../src/v2-lab/commerce/cards/index.ts";
+
+if (import.meta.env.VITE_COMMERCE_V2 === "1") {
+  if (card.kind === "COMMERCE_CART") return <LiveCartCard {...card.props} />;
+  if (card.kind === "COMMERCE_SELLER_ORDERS") return <SellerOrdersCard {...card.props} />;
+  if (card.kind === "COMMERCE_PROMO_CAROUSEL") return <PromoCarouselCard {...card.props} />;
+  if (card.kind === "COMMERCE_INTEREST_AD") return <InterestAdCard {...card.props} />;
+  if (card.kind === "COMMERCE_SMART_SUGGESTION") return <SmartSuggestionCard {...card.props} />;
+}
```

## 4. Database Tables Needed (Future Migration)
- `commerce_interest_profiles (user_id, category, score, disabled, updated_at)` — PK `(user_id, category)`. **No message text column.**
- `commerce_ad_impressions (user_id, ad_id, utc_day, count)` — PK `(user_id, ad_id, utc_day)` for the max 3/day cap.
- `commerce_guest_carts (guest_id, payload_json, expires_at)` — TTL 24h (`expires_at <= now()` pruned by scheduled job).
- Reuse existing `deal_threads` and agreement card schema on checkout (one row per seller, `payment_method = 'CASH_ON_DELIVERY'`).

## 5. New Packages Required
**None.** Uses only existing `react`, `framer-motion`, and `lucide-react`.
