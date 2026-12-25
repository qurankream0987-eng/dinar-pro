# Jassim Ads & Jassim Connect — Audit & Fixes Report (2026-12-25)

**Base branch:** `claude/jassim-ads-phase1-integration` @ `344217ab0f48f34a6563a8fc4fdea36a92603690` (PR #193)  
**Target branch:** `gemini/jassim-ads-connect-audit-fixes-2026-12-25`  
**Railway `acceptance`:** Read-only inspection only — no deploys, config, or DB changes made.

---

## Fixes Applied (11 files)

### Jassim Connect (4 files)
1. **`artifacts/api-server/src/connect/network.ts`** `[HIGH]`
   - `ConnectNetwork.native()` ignored `options.maxBytes` and `options.truncateAt`, enforcing a hardcoded 128 KiB cap.
   - Because tests inject a mock `transport` (hitting the streaming reader path), this bug was hidden from tests while breaking real production HTTPS calls: public catalog reading (`PAGE_MAX_BYTES = 1.5 MiB`), Meta Tag site verification (`truncateAt: 65536`), and inline-checkout framing checks (`truncateAt: 1024`).
   - Fixed by passing `{ maxBytes, truncateAt }` to `native()` with a `settled` guard so `req.destroy()` never double-settles.
2. **`artifacts/api-server/src/routes/connect.ts`** `[MEDIUM / LOW]`
   - Replaced untrusted `https://${req.get("host")}` in `/connect/outbound` and `/connect/public-cart` inline-checkout `frame-ancestors` checks with a validated `appOrigin()` helper derived from `process.env.APP_ORIGIN` (HTTPS only).
   - Reused `appOrigin()` in `GET /connect/oauth/callback` instead of `process.env.APP_ORIGIN!`.
3. **`artifacts/api-server/src/connect/manual-link.ts`** `[LOW]`
   - Replaced `===` with `crypto.timingSafeEqual` when comparing SHA-256 hex digests for the Jassim driver handover code.
4. **`artifacts/dinar/src/pages/Connect.tsx`** `[LOW]`
   - Moved `setModeDraft(null)` inside the async callback passed to `run(...)` so the user's participation-mode draft is preserved if saving fails.

### Jassim Ads (7 files)
5. **`artifacts/api-server/src/lib/welcome-ads.ts`** `[HIGH]`
   - `displayPlacementEngagement` (`LISTING` branch) skipped `isServingCampaign(campaign, now)`, `productTypeSnapshot === "PRODUCT_BOOST"`, and self-click (`campaign.sellerId === input.viewerId`) checks.
   - It also called `recordAttributionEvent(..., invalidTraffic: !verdict.qualified)` even for rejected IVT clicks, causing double-counting in `campaignReport` and polluting conversion attribution.
   - Fixed to match `storeEngagement`: enforce serving/productType/self-click checks and only record attribution events when `verdict.qualified === true`.
6. **`artifacts/api-server/src/lib/ads/ad-review-store.ts`** `[MEDIUM]`
   - Added optimistic concurrency check (`eq(adCreativeReviews.seq, current.seq)`) and `.returning()` in `decideCreativeReview`, returning `REVIEW_CONFLICT` if a concurrent decision updated the row first.
7. **`artifacts/api-server/src/lib/ads/ad-click-store.ts`** `[MEDIUM / LOW]`
   - Wrapped IVT history lookup + click insert in `db.transaction` with `pg_advisory_xact_lock(hashtext('ad-click:' + promotionId))` so concurrent burst clicks cannot bypass `maxClicksPerVisitor`.
   - Hardened `clickSignalHash` so production does not fall back to the hardcoded `"jassim-ads-local"` salt (uses `ADS_IVT_SALT`, then `SESSION_SECRET`, else returns `null` in production).
8. **`artifacts/api-server/src/lib/ads/ad-preferences.ts`** `[MEDIUM]`
   - Added the 5 missing served placements (`FEATURED_STORE`, `STORE_BOOST`, `PRODUCT_BOOST`, `CATEGORY_SPONSORSHIP`, `SEASONAL`) to `PLACEMENT_WORDS` so chat preference commands recognize them.
9. **`artifacts/api-server/src/lib/promotion-campaigns.ts`** `[LOW]`
   - Added Arabic labels for `STORE_BOOST`, `FEATURED_STORE`, `CATEGORY_SPONSORSHIP`, and `SEASONAL` to `PLACEMENT_WHERE` so raw enum keys are not shown to sellers.
10. **`artifacts/api-server/src/ai/task-session/ads-campaign-service.ts`** `[LOW]`
    - Tightened `releasePendingStopClaim` `WHERE` clause to also match `campaignId` and `requestedAt`.
11. **`artifacts/dinar/src/pages/admin/AdminAdPlacements.tsx`** `[MEDIUM]`
    - Added the 6 missing ad `productType` entries (`TOP_BAR_AD`, `PRODUCT_BOOST`, `STORE_BOOST`, `FEATURED_STORE`, `CATEGORY_SPONSORSHIP`, `SEASONAL_CAMPAIGN`) to `TYPES`, with `subjectKinds: ["STORE"]` for store-only placements (`STORE_BOOST`, `FEATURED_STORE`).

---

## Verification Performed

- **Pure Node 26 unit tests (`node --test`) — 39/39 passed:**
  - `ads-preferences.test.ts` (9/9)
  - `ads-catalog-completion.test.ts` (10/10)
  - `ads-review-gate.test.ts` (6/6)
  - `ads-ivt-click.test.ts` (6/6)
  - `ads-payment-contract.test.ts` (8/8)
- **Arabic `parsePreferenceCommand` check for all 5 newly added placements + regression cases — 7/7 passed.**
- **NOT run locally** (no installed `node_modules` / PostgreSQL / Chromium in this audit workspace):
  - Full `pnpm run typecheck` and builds
  - DB-backed integration tests (`jassim-ads-*`, `connect-*`, `welcome-ads*`)
  - Browser E2E journeys

Please run `pnpm run typecheck` and the affected DB suites on a disposable loopback PostgreSQL before merging into `claude/jassim-ads-phase1-integration`.

---

## Remaining Open Items (Left for Claude / Owner Review)

These require UI/product decisions and were intentionally **not** modified here:
- **`HeroSponsored` unmounted** (`artifacts/dinar/src/features/ai/DisplaySponsored.tsx:70`): exported but not rendered anywhere.
- **No Admin UI for `ad_creative_reviews`** (`GET /admin/ads/reviews`, `POST /admin/ads/reviews/:listingId/decision` exist on backend only).
- **Chat card renderers missing** for `ADS_PREFERENCES`, `ADS_ADVICE`, `ADS_SHELF`, `ADS_GO_SELL`, `ADS_CAMPAIGN` (currently text-only prompts in chat; `AdPlacementPreferences` is mounted on `/account`).
- **`WelcomeSponsored.tsx` click tracking**: impressions recorded server-side, card `<Link>` has no click engagement call.
- **`PRODUCT_BOOST` viewer preference**: exposed in `AD_PREFERENCE_PLACEMENTS`, but `marketplace-listings.ts` / `recommendations.ts` check `SPONSORED_SEARCH` / `SPONSORED_RECOMMENDATION` instead.
- **Outdated doc**: `JASSIM_ADS_COMPLETION_AND_HANDOFF.md` predates `SHELF_PLACEMENTS`, `ad-click-store`, `ad-wallet`, `ad-audience`, and `jassim-bird`.
- **Railway log note**: `/app.webmanifest` returns `401` in `acceptance` because `ACCEPTANCE_GATE_PASSWORD` gates all requests in acceptance.
