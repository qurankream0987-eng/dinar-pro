# Jassim Bird («جاسم الطائر») — delivery report (2026-12-16)

Evidence, not claims. Every database command ran on a disposable PostgreSQL 18.7 on 127.0.0.1:55432
on the build machine, or on the throwaway `postgres:18` service of the GitHub Actions job. Nothing
was merged, deployed, or run against a shared Acceptance or Production database. No payment provider
was configured and no money moved. Jassim Connect is not imported, wrapped or depended on. Jassim
Challenge is not implemented.

## 1. Branch

`claude/jassim-ads-unified-completion-2026-12-16` — the same branch as the Jassim Ads completion,
by the owner's decision («ابنه بنفس الفرع فهو تابع له ولذكائه»).

## 2. Final commit SHA

See `git log -1` on the branch; the SHA of the commit that adds this report is given in the
delivery message. The Actions run that holds the browser evidence is named in section 16.

## 3. Base

Bird work starts on the same branch at `3401ee873058f621ca7b548cad11e4c976a1d635` (Jassim Ads report
with browser results). The branch itself started from `claude/jassim-ads-phase1-integration` @
`88a081903f181440336c71178f2a83d8182bc6e4`.

## 4. Commits

| Commit | Content |
|---|---|
| c4e28e9 | Slice 1: tables (migration 0103) and the central JOD duration pricing |
| 2d166ff | Slice 2: campaign service, REST routes, integration suite JB-01..14 |
| f1fca0c | Slice 3: the conversation turn for merchants and players (JBC-01..05) |
| ec0c4ad | Slice 4: animated falcon strip, campaign, round, Reward Pass and verification cards |
| 11d733a | Browser journey in GitHub Actions; client reads the route envelopes |
| e53a811 | Browser driver reads the m:ss timer |
| 9befcc6 | Browser journey: manual round by a user who has not played; `routes/index.ts` back to CRLF |
| 567e7a4 | A re-read manual list keeps the still-playable campaigns (defect found in the browser) |
| acc29fc | Bird delivery report |
| 01bcef6 | Phase C: any wallet currency, physical-prize contact, store employee |
| (this commit) | Report: Phase C evidence |

## 5. What it does

- **A campaign format of Jassim Ads.** A Bird campaign is one canonical `promotion_campaigns` row
  (product type `JASSIM_BIRD`, paid from the sandbox ad wallet) plus a `bird_campaigns` row with the
  rules, reward, inventory and window. It is never listed as a placement campaign (`notBirdCampaign`
  in the campaign readers).
- **Merchant by conversation.** «أنشئ حملة جاسم الطائر» → product pick (or the only product) →
  draft card; edits in plain Arabic (question, answers, reward, winners, attempts, mechanic,
  duration in days/weeks/hours, «ونص»); price shown before approval; «موافق» charges once.
  Pause, resume, stats («كم شخص شاف حملة جاسم الطائر؟»), cancel draft. The card re-reads the
  server every 30 s while live, and on history reload.
- **Mechanics:** single question, first N, multi-question (one appearance), multi-stage (one stage
  per appearance), everyone wins, keyword, product discovery.
- **Rewards:** coupon, physical, cash, digital; atomic reservation under a row lock.
- **The automatic bird:** signed-in users only, never visitors; also ad-free paid subscribers
  (owner decision 2026-12-16 08:09, Bird only — other ads stay hidden for them). One per account
  every 3 hours, counted from when the bird left. Visible 60 s; ignored → it leaves and the cooldown
  starts. Wrong answer → «ليست الإجابة الصحيحة هذه المرة، حظاً أوفر!», the bird leaves.
- **Manual exception:** «أريد حملة جاسم الطائر» lists the playable campaigns; the user picks one.
  Listing starts nothing; playing neither bypasses nor resets the cooldown.
- **Reward Pass:** QR (`JASSIM-BIRD:<token>`) and a 10-character short code shown as `XXXXX-XXXXX`,
  derived by HMAC from the reward id; only their hashes are stored. The merchant verifies by camera
  (BarcodeDetector) or by typing the code, then redeems once. A repeat gets «هذه الجائزة سبق
  استردادها ولا يمكن استخدامها مرة أخرى».
- **Analytics:** idempotent `bird_events` (impression, manual start, dismiss, expiry, correct,
  wrong, win, redeem, verify ok/fail, repeat).

## 6. Source paths

- `lib/db/src/schema/jassim-bird.ts`, `lib/db/drizzle/0103_jassim_bird.sql`
- `artifacts/api-server/src/lib/ads/bird-pricing.ts`, `lib/ads/jassim-bird.ts`, `lib/ads/bird-exclusion.ts`
- `artifacts/api-server/src/routes/jassim-bird.ts`
- `artifacts/api-server/src/ai/jassim-bird-turn.ts` (gate in `conversation-runtime.ts`, reload in `promotion-turn.ts`)
- `artifacts/dinar/src/features/ai/JassimBird.tsx`, `JassimBird.css`; wiring in `PromotionSurface.tsx`,
  `promotion-types.ts`, `pages/Ai.tsx`
- Tests: `artifacts/api-server/test/jassim-bird*.test.ts`, `artifacts/dinar/test/jassim-bird-ui.mjs`

## 7. Migrations

`0103_jassim_bird`, additive only: `bird_campaigns`, `bird_exposures` (partial unique index: one
open automatic bird per user), `bird_participations`, `bird_attempts` (unique idempotency key),
`bird_rewards` (token and code hashes, unique), `bird_events` (unique dedup key). Registered in the
release manifest, `REVIEWED_PENDING_MIGRATIONS`, the development-tls journal test and the readiness
head tag. Rehearsal: every local suite run applies 0000→0103 to a fresh database through the release
migrator (prelude exit 0); readiness and development-tls pass on 0103. Not applied to any shared database.

## 8. API and smart-card contract

REST under `/api/jassim-bird/*` (404 unless `DINAR_JASSIM_ADS=true`; every route requires sign-in):
`GET current`, `GET cooldown`, `GET exposures/:id`, `POST exposures/:id/dismiss`,
`POST exposures/:id/answer`, `GET campaigns`, `POST campaigns/:id/play`, `GET rewards`,
`GET rewards/:id`, `POST rewards/:id/confirm-cash`, `POST merchant/verify`, `POST merchant/redeem`,
`GET merchant/campaigns/:id`.

Conversation cards ride the existing `PROMOTION` surface as `promotion.view = "JASSIM_BIRD"` with
`jassimBird` (one of MERCHANT, PICK_LISTING, MERCHANT_LIST, MANUAL_LIST, PLAY, REWARDS, VERIFY,
NOTICE) and the server-written follow-up state `birdQuery`. The client accepts that view only on the
PROMOTION surface and only with a known card kind; anything else is dropped. No new result-set kind
was added, so search state is untouched.

## 9. Reward issuance and redemption

A win is told only after the reward row is committed. Reservation, issue and inventory are one
transaction with the campaign row locked: the last reward goes to exactly one winner. Redemption is
online only, by the campaign's own merchant, under a row lock; another merchant's code answers like
an unknown code; failed checks are throttled (10-minute window). Cash: the merchant's redemption marks
it handed over, the winner confirms receipt. No wallet, balance or escrow funds any prize.

## 10. Pricing — verified examples

5 JOD covers up to 72 hours; each extra day or hour is 1 JOD; part of an hour is billed as a full
hour; JOD with three minor digits; integer arithmetic only. Verified (jassim-bird-pricing 6/6,
JB-01, JBC-02): 72 h = 5.000; 3 d + 1.5 h = 7.000 (shown before approval, «جزء الساعة يُحسب ساعة
كاملة»); 4 d = 6.000; a cheaper full-day option is offered when it exists. Price is the same in every
market; non-JOD wallets are refused with no charge.

## 11. Three-hour cooldown

Server-side, per account, from the moment the bird ended (answer, dismiss, or 60-second expiry).
Atomic per user: two tabs or devices get the same open bird or none. Verified in JB-04, JB-05, JB-06
and in the browser (reload after a wrong answer and after dismiss shows no bird).

## 12. Manual campaign discovery

Verified in JBC-03 (conversation), JB-06 (service) and the browser: the list starts no round, the
picked campaign plays with the sponsored label and the advertiser, and no automatic bird returns.

## 13. Security and authorization

Visitors get 401 from every route and the web app never asks (browser: zero bird requests). The
accepted answers never leave the server (JB-03, JBC-02, browser page-content check). Foreign campaign
reads are not 200 (JBC-02). Outsider verification gets «مرفوض» (JBC-04). Token and code stored only
as hashes (JB-07). Reward Pass tokens are never written into the chat; the card fetches them on open.

## 14. Concurrency

JB-01 two parallel approvals charge once; JB-08 two correct answers for the last reward: one WON,
one SOLD_OUT, never two issued; JB-09 parallel redemption: one wins, the other gets «already
redeemed»; JB-10 a retried answer with the same key consumes nothing twice.

## 15. Unit and integration results (disposable DB, outbound=0)

| Suite | Result |
|---|---|
| jassim-bird-pricing | 6/6 |
| jassim-bird (JB-01..14) | 14/14 |
| jassim-bird-conversation (JBC-01..05) | 5/5 (rerun after 567e7a4: 5/5, with jassim-bird 14/14 and pricing 6/6 in one chain) |
| Regression: ads-path-parity 7, jassim-ads-campaigns 16, jassim-ads-card-continuity 8, jassim-ads-conversation-integration 17, jassim-ads-phase1 5, jassim-ads-phase2 8, jassim-ads-reference-scenarios 7, promotion-intent 6, promotions 6, jassim-ads-wallet 7 | all pass |
| readiness, development-tls on 0103 | pass |

Typecheck: api-server, libs and the web app exit 0; web build exit 0. After 567e7a4: jassim-ads-conversation-integration 17/17, jassim-ads-card-continuity 8/8, promotions 6/6, promotion-intent 6/6.

## 16. Browser evidence (GitHub Actions, real Chromium)

Workflow `claude-jassim-ads-browser`, run 49757899458 on commit 567e7a4 (Chromium on ubuntu-latest,
throwaway `postgres:18`, outbound=0): `jassim-bird-browser-journey` 1/1 pass, 77 of 77 checks, no page
errors, no console errors, no external requests. Same run: batch1-ads 1/1, jassim-ads-plan 1/1,
welcome-ads 3 skipped by design (unchanged baseline; not counted as passing).

Checks cover: a visitor gets no bird and makes no bird request; on mobile (390 px) and desktop
(1440 px) the strip is labelled «مُموَّل», names the advertiser, shows the campaign message, the
question and a 60-second timer, never overlaps the composer or the send button, has no sound element
and no horizontal overflow, and the accepted answer is nowhere in the page; wings animate when motion
is allowed and every animation is `none` under reduced motion; a wrong answer shows the fixed message
and the bird leaves; reload after a wrong answer or a dismiss shows no bird (cooldown); a played
campaign is not offered again; the manual list starts nothing, its round is labelled sponsored and
the automatic bird does not return; a win opens the Reward Pass with a QR image and an `XXXXX-XXXXX`
code; the merchant verifies the code, redeems it once, a second check says it was already redeemed
and no redeem button is offered; «أنشئ حملة جاسم الطائر» asks which product and opens a draft card
with the price, the missing fields and no approve button. The test then reads the database: one
reward, held by the winner, status REDEEMED; one draft created by the chat.

Screenshots (artifact `jassim-ads-browser-evidence`, folder `jassim-bird`): bird-strip-mobile,
bird-wrong-mobile, bird-manual-list-mobile, bird-strip-desktop, bird-reward-pass-desktop,
bird-merchant-redeemed-desktop, bird-merchant-draft-desktop.

The browser runs found two defects that are fixed on the branch: the client read the reward and
verification routes without their envelopes (11d733a), and a manual list was replaced by a
«previous list» notice when the web app re-read the conversation right after the turn (567e7a4;
JBC-03 now covers the re-read).

## 17. Arabic and RTL

All Bird text is Arabic; the strip and cards compute `direction: rtl` in the browser; no horizontal
overflow at 390 px and 1440 px; screenshots in the run's evidence artifact.

## 18. No live payment, no Production

Confirmed. The fee moved only in the sandbox ad wallet on disposable databases. No provider,
no Railway variable, no shared database, no merge, no deployment.

## 19. Known limitations and blockers

| Requirement | Status |
|---|---|
| Campaign format, pricing, approval from sandbox wallet | VERIFIED IMPLEMENTED |
| Automatic bird, 60 s, 3 h cooldown, wrong-answer message | VERIFIED IMPLEMENTED |
| Manual discovery exception | VERIFIED IMPLEMENTED |
| Merchant creation by conversation, edits, pause/resume/stats | VERIFIED IMPLEMENTED (deterministic Arabic phrases; no model call) |
| Seven mechanics | VERIFIED IMPLEMENTED at the service level; the chat sets the mechanic by phrase |
| Reward Pass, QR and code, single redemption | VERIFIED IMPLEMENTED |
| Camera scanning | IMPLEMENTED — NOT VERIFIED (needs a real camera; the typed-code path is verified in the browser) |
| Cash confirmed by a payment provider (PROVIDER_VERIFIED) | NOT IMPLEMENTED (no provider may be activated) |
| Redemption by a store's staff account | VERIFIED IMPLEMENTED in Phase C (section 21) |
| Markets with a non-JOD ad wallet | VERIFIED IMPLEMENTED in Phase C (section 21); rates are sandbox reference values |
| Physical prize: save the pass, share a phone with the advertiser | VERIFIED IMPLEMENTED in Phase C (section 21) |
| Live payment, public serving | BLOCKED pending the owner's separate approval |

Pre-existing and unrelated: running `jassim-ads-wallet` then `jassim-ads-campaigns` in one database
fails CMP-10 and GSFM-02; it fails the same way at c4e28e9 before any Bird code. Each passes alone.

## 20. Independent review

```sh
git fetch origin claude/jassim-ads-unified-completion-2026-12-16
git checkout claude/jassim-ads-unified-completion-2026-12-16
pnpm install --frozen-lockfile
pnpm -w run typecheck:libs
(cd artifacts/api-server && npx tsc -p tsconfig.json --noEmit)
(cd artifacts/dinar && npx tsc -p tsconfig.json --noEmit && pnpm run build)
# disposable Postgres only:
cd artifacts/api-server
DINAR_LOCAL_PG=postgres://<user>@127.0.0.1:<port> sh test/isolation/local-suite.sh \
  jassim-bird-pricing.test BDINAR_PROMOTIONS_ENABLED=true BDINAR_TEST_DATABASE=development
# repeat for jassim-bird.test and jassim-bird-conversation.test;
# browser: push to the branch or read the claude-jassim-ads-browser workflow run and its artifact.
```

## 21. Phase C — the owner's three decisions (11:25 and 11:27)

Built on the same branch, with the same limits: no merge, no deploy, no provider, no money,
disposable databases only, no Connect code.

### 21.1 Any wallet currency («نحسب صرف العملة ... يحسب جاسم التكلفة»)

- The price stays a JOD amount from the central pricing; it is converted for the wallet's currency
  with a central rate table (`commercialPolicy.birdExchangeRates`, integer minor units, BigInt, half
  up). No live exchange-rate call is made.
- The rate is locked when the merchant sees the price (30 minutes). Approval charges exactly the
  locked amount; a changed rate, a changed market or a stale lock refuses with no charge
  (`PRICE_REFRESHED`, `MARKET_CHANGED`); a currency with no rate refuses (`CURRENCY_NO_RATE`).
- The merchant card shows both amounts and the rate: the JOD total, then «يُخصم من محفظتك 3.036 د.ك»
  and «السعر 1 د.أ = 0.4337 د.ك، ثابت حتى …». The ledger row is in the wallet currency and keeps `jodMinor`, `perJod` and the policy
  version.
- **For the owner to confirm:** the default rates are sandbox reference values, not market rates:
  KWD 0.4337, SAR 5.289139, AED 5.179831, QAR 5.133992, BHD 0.530324, OMR 0.542313, USD 1.410437
  per 1 JOD. They are policy values the owner sets before any live use.

### 21.2 Physical prizes («رمز يستطيع حفظه ... أو يكتب رقمه ويصل الرقم إلى المعلن»)

- «احفظ بطاقة الجائزة» saves the Reward Pass (QR, code, prize, advertiser, expiry) as a PNG on the
  device, through the phone's share sheet where it exists and a download otherwise. No network call.
- For a physical prize the pass offers a box: the winner types a phone number and ticks consent to
  share it with this advertiser only, for handing over this prize. Nothing is shared without the
  tick. The winner can withdraw it while the prize is uncollected.
- Only the campaign owner sees the number, on that campaign's card, with a call link. Another
  merchant, a staff member or a player gets 404. The number is erased when the prize is redeemed or
  expires, and a share after that is refused. Coupons, cash and digital prizes do not offer the box.
- Redemption still goes through the server-side code check; a saved picture alone collects nothing.
- Table `bird_reward_contacts` (migration 0104).

### 21.3 A store employee («الصرف والإحصاءات»)

- The owner adds an employee in chat: «أضف موظفًا لجاسم الطائر رقمه 0791234567» and removes one
  with «أزل الموظف 0791234567 من جاسم الطائر». The number must belong to an active Jassim account,
  and the owner needs a registered business («عندي متجر اسمه …»).
- The grant is a normal business delegation (the existing permission system), human, business-wide,
  for 89 days, with two new capabilities: `business.bird.redeem` and `business.bird.stats`.
- The employee can verify and redeem rewards of that owner's campaigns in the same market (the
  redemption records the employee and «on behalf of» the owner), and see aggregate numbers only
  («إحصاءات جاسم الطائر»). The employee cannot see winners or phone numbers, cannot create, edit,
  pause, fund or approve a campaign, and cannot act for any other merchant. After removal every
  call returns 404.
- There is no web screen for granting outside Jassim Connect, which is excluded; the chat is the way.
- Migration 0104 widens `business_delegations_capabilities_valid` to the two new capabilities and up
  to 10 items (added NOT VALID, then VALIDATE). OpenAPI enums and the generated clients follow.

### 21.4 Evidence

Commit `01bcef6` (Phase C). Disposable PostgreSQL 18.7 on loopback, outbound=0, migrations through 0104.

| Suite | Result |
|---|---|
| jassim-bird-phase-c (JBC-01 KWD wallet, JBC-02 contact, JBC-03 employee) | 3/3 |
| jassim-bird-pricing (BP-01..09, incl. conversion, rounding, no rate, lock) | 9/9 |
| jassim-bird 14/14, jassim-bird-conversation 5/5 | pass, in one chain with the two above |
| business-delegations 4/4, d4-d5-isolation-security 8/8, d5-seller-employee-acceptance 3/3, wave02-d4-d5-seller-journey 5/5 | pass (the capabilities check changed) |
| development-tls 7 pass + 1 live-TLS skip (unchanged baseline, not counted), readiness 16/16 | pass on 0104 |
| jassim-ads campaigns 16, card-continuity 8, conversation-integration 17, cpc-wallet 9, phase1 5, phase2 8, plan 4, reference-scenarios 7, season-category 8, stop-concurrency 3, wallet 7 | pass, each in its own database |

Typecheck: api-server, libs and web exit 0; web build exit 0.

Run in one shared database, the eleven Jassim Ads suites fail by order in conversation-integration
(1), cpc-wallet (1), phase2 (6) and plan (1). The same chain fails the same way at `acc29fc`, before
Phase C, so this is an existing ordering effect between suites, not a Phase C change.

Browser: workflow `claude-jassim-ads-browser`, run 49790553015 on `01bcef6`, success.
`jassim-bird-browser-journey` 1/1, 83 of 83 checks, no page errors, no console errors, no external
requests. New checks: the pass downloads as `jassim-bird-<code>.png` and shows the saved note; the
contact box is offered unshared, Share stays disabled until consent, shares, then withdraws. The
fixture prize is now physical. Same run: batch1-ads 1/1, jassim-ads-plan 1/1, welcome-ads 3 skipped
by design (not counted). New screenshot: bird-contact-shared-desktop.

Not verified in a browser: the merchant's contact list on a live campaign card and the employee's
stats card (both covered by the server suites above), and the phone share sheet on a real phone.

## 22. Pull request review round (2026-12-16, evening)

The owner approved a pull request for review only: no merge, no deploy, no live payment, no money
moved. Source `claude/jassim-ads-unified-completion-2026-12-16`; target
`claude/jassim-ads-phase1-integration` at `88a081903f181440336c71178f2a83d8182bc6e4`, the commit this
branch was cut from (it is an ancestor of every commit here).

### 22.1 Combined test command: parent baseline against this branch

Command (same on both trees, fresh disposable PostgreSQL 18.7 database on loopback per chain):

```
test/isolation/local-suite.sh <suites…> BDINAR_PROMOTIONS_ENABLED=true BDINAR_TEST_DATABASE=development
```

- **Common set:** the 29 Ads suites that exist in both trees, in one database, in alphabetical order.
- **Full set:** the same 29 followed by the 11 suites this branch adds (Ads and Bird).
- **Baseline harness note:** the baseline's `acceptance-fixtures.seed.ts` needs the one-line
  `import "./local-object-storage"` that this branch also adds, so it can seed outside Replit. No
  other change was made to the baseline tree.

| Run | Suites passing | Failing files | Failing tests |
| --- | --- | --- | --- |
| Baseline 88a0819, common | 25 of 29 | 4 | 12 |
| Branch d4ba0de, common | 25 of 29 | 4 | 12 (same) |
| Branch d4ba0de, full | 34 of 40 | 6 | 13 |
| Branch e590086, common (common set unchanged since) | 25 of 29 | 4 | 12 (same) |
| Branch ee3a861, full | 36 of 40 | 4 | 12 (same) |

The four files and twelve tests fail identically on the baseline and on the branch:

- `jassim-ads-campaigns.test.ts`: CMP-10, GSFM-02
- `jassim-ads-conversation-integration.test.ts`: JC-02, JC-16, JC-17
- `jassim-ads-phase2.test.ts`: AP-02, AP-03, AP-04, AP-05, AP-06, AP-07
- `jassim-ads-plan.test.ts`: ADP-01

Each of these files passes when run alone, on both trees. They are an ordering effect between older
suites that share one database. This branch did not introduce them.

At d4ba0de two suites that this branch adds failed only in the full chain. Both were test-data
collisions, found by running the suite after each half of the chain:

- `ads-audience-serving` seeded the search fixture a second time; `organic-ads-separation`
  seeds the same fixed ids first. It also tried to pause rows other suites leave in states that
  cannot be paused by rule.
- `jassim-ads-cpc-wallet` CP-09: rows left by earlier suites in the search placement made the price
  ambiguous. The product refuses to quote on purpose in that case.

Both tests were fixed; no product rule was loosened. At ee3a861 all 11 suites this branch adds
pass in the full chain, and each passes alone.

### 22.2 Independent review and what changed

Two reviewers that did not write the code read the diff, one for security and one for correctness.

Fixed in e590086 (tests JBC-03, JBC-04, CE-09):

- **Employee:** an active account with a verified phone only. The owner sees the name. Lookups are
  limited to 10 an hour. Same-day re-grant after removal works. Removal covers every business and
  draft grants. Staff never play their employer's campaigns.
- **Contacts:** a shared number is erased when the prize expires, both on a redeem attempt and by
  a sweep every 10 minutes.
- **Rounds:** the lock order is campaign, then round, which removes a deadlock with pause. A refused
  answer commits the round's end. A replayed "next question" returns the open question. A rules
  change ends open rounds. An exhausted campaign reopens on unlimited or larger stock.
- **Merchant text:** Arabic-Indic digits, bare domains and handles count as contact details.
- **Conversation:** a repeated approval says nothing new was charged. «تحقق من الكود» is Bird only
  with Bird context. In Ads, «اعرض البطاقة», «جدد» and «renew» with no campaign word stay out of
  Ads unless the conversation holds the seller's campaign.

Open for the owner (not changed):

- **Creative review:** merchant question and prize text have no human creative review.
- **Multiple accounts:** nothing stops one person playing from several accounts; winners' phones
  are not required to be verified.
- **Grant messages:** the grant reply still says whether a number has an account.
- **Reward-code hash:** reward codes are stored as unkeyed SHA-256, and the token key reuses
  SESSION_SECRET.
- **Verification throttle:** the merchant verify throttle has a small race.
- **GET requests:** two GET routes change state (exposure start, expiry).
- **Prize value:** there is no upper bound on a cash prize's value. An extreme value returns 500
  rather than 400.
- **FX policy:** the FX lock does not record the rate policy version.
- **Migrations:** 0103 user foreign keys have no ON DELETE. Bird rows are missing from the privacy
  export.
- **Wallet payment check:** `payCampaignFromWallet` checks only ACTIVE for an existing purchase.
- **Contact phone:** the contact phone is checked loosely.
- **Strip:** the strip can flicker for a new bird, and its dismiss call has no catch.

### 22.3 Evidence after the fixes

- **Server:** Bird chain 32/32 (14 + 5 + 9 + 4). Delegation and employee suites 20/20 (4 + 8 + 3 + 5).
- **Checks:** TypeScript is clean.
- **Browser (GitHub Actions):** run 49925941250 at e590086, Bird journey 83/83, Ads journeys pass.

Nothing was merged or deployed. No provider key was set, no charge was made, and no shared
database was touched.

## 23. Automated review of PR #8 (Graphify), fixed in `8dbfb8e`

Each finding was checked against the code before any change. Each new test fails on the previous code.

| Finding | Verdict | Fix and test |
|---|---|---|
| Renewal quote reports a shortfall when the wallet cannot be read | real | says the wallet cannot be read, holds nothing to approve (CE-08) |
| `playableCampaigns` limits to 50 before filtering | real | reads live campaigns in pages of 50, up to 20 pages (JBC-05) |
| Merchant pause or rules edit starts the viewer's 3-hour cooldown | real | `CAMPAIGN_ENDED` rounds start no cooldown (JBC-05) |
| Blank extra answer slot refused as EMPTY | real for API callers | blank slots are left out (JBC-05) |
| Camera stays on if the scanner closes during the permission prompt | real | a stream granted after unmount is stopped; no automated test |
| `bird_campaigns_live_paid` passes on NULL end or price | real | migration 0105 adds `IS NOT NULL` guards, NOT VALID then validated (JBC-05) |
| Ordinal shifts after a shown listing is removed | real | indexes the list as shown (REF-17) |
| Title ignored when it and the time disagree | real | both offered to the seller (REF-16) |
| `HIDE_CARD` template-literal backslashes | not a bug | `\\s` in a template literal is `\s` for `RegExp`; checked in Node |
| `paidCampaignForDraft` returns the unit price | no effect | its only caller does not read `priceMinor` |

Migration 0105 (`0105_jassim_bird_live_paid_not_null`): replaces one CHECK on `bird_campaigns` with a strictly
narrower one for rows the application never writes. Rollback: restore the 0103 CHECK.

Evidence at `8dbfb8e`: typecheck clean (api-server, web, db); `development-tls` 7/7, `readiness` 16/16,
`ads-listing-reference` 17/17, Bird chain 33/33, `jassim-ads-card-continuity` 9/9, `jassim-ads-cpc-wallet` 9/9,
`ads-audience-serving` 7/7. Full combined chain: 36/40, failing only the same 4 files and 12 tests as the
baseline. Browser run 49929685512: Bird journey 83/83.

## 24. Second automated review of PR #8 (Graphify), fixed in `977a9ef`

Each finding was checked against the code first. Each new server test fails on the previous code.

| Finding | Verdict | Fix and test |
|---|---|---|
| «موافق» can charge a catalog price changed since the quote | real | the wallet takes the amount shown; a different amount is refused, nothing charged, new price told (W-08, CE-10) |
| A retried paid authorisation can be refused with «لم يُخصم أي مبلغ» | real | idempotent replay checked before every gate (W-09) |
| A paused campaign can be bought again | partly: the unique index already blocked it, as a database error | duplicate check covers PENDING_PAYMENT, ACTIVE, PAUSED; clean refusal (W-10) |
| `bird_campaigns_cash_value_valid` passes on NULL amount or currency | real | migration 0106 adds `IS NOT NULL` guards, NOT VALID then validated (phase-c JBC-01) |
| «سلم» with Arabic-Indic digits on a verification card only verifies | real | the redeem branch reads digits like the others (JBC-04) |
| Bird strip clears a new bird on the previous countdown's 0 | real (showed as a flicker and an extra request) | countdown derived in render; no unit harness renders the strip |
| Reward pass sheet takes a late answer for a reward it left | real | answers for another reward are dropped; no automated test |
| Name picked during a choice list is not checked against the list | by design | resolves only among the seller's own listings and opens a draft; paying needs its own «موافق» |
| Ordinal with no shown list returns NONE | by design | the caller lists the products and asks |
| Two scan loops after a fast stop and restart (P3) | optional | a second read-only verify at most; not changed |

Migration 0106 (`0106_jassim_bird_cash_value_not_null`): replaces one CHECK on `bird_campaigns` with a strictly
narrower one for rows the application never writes. Rollback: restore the 0103 CHECK.

Evidence at `977a9ef`: typecheck clean (api-server, web, db); `development-tls` 7/7, `readiness` 16/16,
`ads-listing-reference` 17/17, `jassim-ads-wallet` 10/10, `jassim-ads-card-continuity` 10/10,
`jassim-ads-cpc-wallet` 9/9, `jassim-ads-season-category` 8/8, `ads-audience-serving` 7/7, Bird chain 33/33.
Full combined chain: 36/40, failing only the same 4 files and 12 tests as the baseline. Browser run
49937903380: Bird journey 83/83.

## 25. Third automated review of PR #8 (Graphify), fixed in `6368606`

Each finding was checked against the code first. Each new server test fails on the previous code
(log `failbefore-r3`), and passes after the fix.

| Finding | Verdict | Fix and test |
|---|---|---|
| A listing unpublished or stopped by review can still award a prize to a round already on screen | real | `answerBird` applies the serving rules to the listing; the round ends as the merchant's, nothing is issued (JB-15) |
| «الحلوى» or «محلنا» in a Bird question splits the question at «حل» | real | the answer keyword is a whole word (JBC-01) |
| «120 days ago» is read as 20 days | real | the English count starts at a word boundary and takes up to three digits; the Arabic pattern already starts after «قبل/من» (REF-18) |
| Wallet status says a provider is configured from an environment variable alone | real (status only; money was already gated by the sandbox mode) | no provider registry exists in this release, so the status never says configured (W-01) |
| Draft lookup returns the per-day price for per-click campaigns | real but unread | the unused field is removed; its only caller reads the id, status and end date |
| The manual campaign list stays hidden after one round | real | the list comes back after the outcome (browser check «manual: the list comes back after the outcome») |
| Rounds ended by a merchant edit or pause start no cooldown | by design | an answered round ends at once with its own reason; only rounds the viewer did not finish are ended by the merchant |
| Any short reply is claimed as a product choice | no change | a reply that names no listing returns null from the Ads turn, and the router goes on to the next handler |
| An expired automatic round blocks new ones | no change | every serve and answer closes expired rounds under the per-user lock first (JB-05 shows a new bird after expiry) |
| A number beats «two weeks» in a mixed sentence | by design | the number the seller wrote wins, as in Arabic; the card shows the days before any «موافق» |

No migration in this round. Evidence at `6368606`: typecheck clean (api-server, web, db);
`ads-listing-reference` 18/18, `jassim-ads-wallet` 10/10, `jassim-ads-card-continuity` 10/10,
`jassim-ads-cpc-wallet` 9/9, `jassim-ads-reference-scenarios` 7/7, `development-tls` 7/7,
`readiness` 16/16, Bird chain 34/34 (15 + 5 + 9 + 5). Full combined chain: 36/40, failing only the
same 4 files and 12 tests as the baseline. Browser run 49945445355: Bird journey 84/84, with no page
errors, console errors or external requests.

## 26. Fourth automated review of PR #8 (Graphify), fixed in `8aed40d`

Each finding was checked against the code first. Each new server test fails on the previous code
(log `failbefore-r4`: JB-16 and JB-18 hit a raw database CHECK error, JB-17 found no refusal), and
passes after the fix.

| Finding | Verdict | Fix and test |
|---|---|---|
| Clearing a cash prize's amount (`rewardValueMinor: null`) falls back to the stored amount, so the check passes | real (the database CHECK `bird_campaigns_cash_value_valid` still refused the write, but as a raw error) | the check reads the patch's own value when it is given, so the merchant gets `CASH_VALUE` and the stored amount stays (JB-16) |
| A null winners count is accepted | real for a live campaign that is not unlimited (the CHECK refused it as a raw error; nothing was stored); a draft may leave it empty by design | a live limited campaign is refused with `WINNERS_INVALID`; a draft still accepts null until approval asks for it (JB-18) |
| «الكل يربح» keeps only the first question and drops the rest without a word | real | more than one question is refused with `TOO_MANY_QUESTIONS`, on new rules and on a switch of mechanic; one optional question is still accepted (JB-17) |

No migration in this round. Evidence at `8aed40d`: typecheck clean (api-server, web); Bird chain
37/37 (18 + 5 + 5 + 9). Full combined chain: 36/40 suites, 360 passing, failing only the same 4 files
and 12 tests as the baseline. Browser run 49952325104: Bird journey 84/84, with no page errors,
console errors or external requests.

## 27. Fourth automated review of PR #8, the other seven findings, fixed in `3677854`

The same review posted seven more findings. Each was checked against the code. The tests came first,
in `ffd4077`, on the unchanged code: JB-05, JB-19, JBC-06 and REF-19 fail there (log `failbefore-r4b`;
for that run only, `withStage` was exported so JBC-06 could build). Browser run 49954049303 on
`ffd4077` stopped at the clock-ahead check: the strip never stayed on screen. It stopped at its first
failure, so it does not show the failed-dismiss and share-sheet checks failing.

| Finding | Verdict | Fix and test |
|---|---|---|
| A device clock ahead of the server makes the automatic bird re-fetch in a tight loop | real | the server sends the time left by its own clock (`msLeft`, and `cooldownMsLeft` for a cooldown); the page counts from when it arrived, and a bird that runs out waits at least a second before the next check (JB-05; browser «clock ahead: the bird stays and is not fetched again», with the device five minutes ahead) |
| Closing the share sheet reads as saved and downloads nothing | real; a download after a closed sheet would go against the user's choice, so none is made | a closed sheet returns `cancelled` and shows no line (browser «pass: a closed share sheet says nothing was saved») |
| An ordinal whose listing is gone gives a no-context answer instead of a choice | partly: the seller was already offered the published listings, but was told there was no list | the gone listing is named as gone (`GONE`), and the published listings are offered; nothing is picked in its place (REF-19) |
| A cash reward row can be stored without an amount or currency | real at the database (the application copies both from a campaign that already must have them) | migration 0107 adds `bird_rewards_cash_value_valid`, as the campaign check; NOT VALID, then validated (JB-19) |
| A question numbered past the next free place is stored at another place | real | refused and explained with `STAGE_GAP` («أضف سؤال» gives the next number); never moved (JBC-06) |
| A failed dismiss leaves an unhandled error (P3) | real | the error is caught; the round still ends on the server after its 60 seconds (browser «dismiss failure: no unhandled error in the page») |
| A stopped and restarted scan can run two camera loops (P3) | real, by timing | each loop belongs to its own camera stream and ends when that stream is no longer the current one; not covered by an automated test, because the browser run has no camera |

Migration 0107 rollback: `ALTER TABLE bird_rewards DROP CONSTRAINT bird_rewards_cash_value_valid`.
It was applied only to disposable local databases.

Evidence at `3677854`: typecheck clean (api-server, web, db); Bird chain 39/39 (19 + 6 + 5 + 9);
`ads-listing-reference` 19/19, `readiness` 16/16, `development-tls` 7/7. Full combined chain: 36/40
suites, 363 passing, failing only the same 4 files and 12 tests as the baseline. Browser run
49954744441: Bird journey 87/87, with no page errors, console errors or external requests.

## 28. Fifth automated review of PR #8 (Graphify), fixed in `5e034e3`

The review of `9355cc0` posted eight findings. Each was checked against the code. The tests came
first, alone, in `d0e6ed4`, on the unchanged code: AU-08, AU-09, REF-DB-08, JB-20 and JBC-07 fail
there (logs `failbefore-r5` and `failbefore-r5-au08-welcome`; JB-20 can only pass once migration 0108
exists). Browser run 49961791413 on `d0e6ed4` failed the new scan check: two quick taps opened two
cameras, and one was still on after stopping.

| Finding | Verdict | Fix and test |
|---|---|---|
| A winner can share a phone number that is not theirs | real | **not changed: waiting for the owner's decision** (share only the account's own verified number, keep free typing with a confirmation, or verify a typed number by SMS code) |
| The frequency cap is applied after the 50 newest campaigns are read, so capped ones can hide an older uncapped one | real | the cap, the viewer's own campaigns and (for display) Product Boost are conditions of the campaign query itself; each candidate counts its impressions through the `(promotion_id, event_type)` index (AU-08: an older campaign behind 50 capped ones still serves on the top bar and in welcome cards) |
| A saved result reopened later shows its ad to a viewer who has since subscribed or turned ads off | real | a restored ad is shown only when the viewer may see ads now: no ad-free plan, and both sponsored search and sponsored recommendations on (a stored result does not say which it came from). Otherwise the ad is left out, never put into the organic part. The viewer is now passed on every reopening path: `getResource`, compare, the result set, the restored conversation and the buyer's comparison (AU-09, including `getResource` itself) |
| A campaign reference only looks at the seller's 60 newest listings | real for sellers with more than 60 | a reference is resolved over all of the seller's listings in the market, reading only id, title, status and publication time; the choices offered stay capped (REF-DB-08: «روج المنتج اللي نشرته 100 days ago» behind 60 newer ones) |
| An unlimited prize with no prize kind passes the database check | real at the database (the application already refuses it) | migration 0108 replaces `bird_campaigns_unlimited_valid` with the same check plus `reward_kind IS NOT NULL`; NOT VALID, then validated (JB-20) |
| «العب الأولى» starts the first campaign of a fresh list, which may differ from the one shown | real when no list was shown or another card came in between | a numbered pick reads the last list this user was shown in the conversation; with none, the list is shown and nothing starts (JBC-07) |
| The countdown ignores a fresh time-left reading for the same bird | real, minor | the deadline follows `msLeft` too; no automated test, because the page never receives a second reading for the same bird today |
| Merchant figures do not follow newer stats (P3) | real | newer figures replace the shown ones; a card without figures keeps them; no automated test |
| A second tap while the camera is opening opens a second camera (P3) | real | a tap while the camera is opening or open does nothing (browser «scan: a double tap opens the camera once and stopping releases it», with a fake slow camera) |

Three test fixes followed, with no product change. In `227a857`, AU-08 pauses only active campaigns:
finished rows from other suites cannot be paused by rule, and in the full chain the broader update
was refused. In `0a27f82`, account registration in the Ads suites (`ads-harness`) and in
`jassim-bird-conversation` moves to the next phone number when the one it picked is already taken.
Their number ranges overlap, and in one chain database a number another suite registered was refused
with 409, which stopped a suite before its first test at random (it stopped `jassim-bird-conversation`
and `jassim-ads-cpc-wallet` in two runs). Any other refusal still fails the test. `0ef1aa5` tried a
separate range instead; its numbers were not valid Kuwaiti numbers, and `0a27f82` reverts it.

Migration 0108 rollback: drop `bird_campaigns_unlimited_valid` and add it back without the
`reward_kind IS NOT NULL` guard (the 0103 form). It was applied only to disposable local databases.

Evidence at `0a27f82` (code as at `5e034e3`): typecheck clean (api-server, web, db). New and changed
suites alone: `ads-audience-serving` 9/9, `jassim-ads-reference-scenarios` 8/8, `jassim-bird` 20/20,
`jassim-bird-conversation` 7/7, `development-tls` 7 passed (its live TLS check is skipped without that database, as before), `readiness` 16/16. Full combined chain: 36/40
suites, 368 passing, failing only the same 4 files and 12 tests as the baseline (log
`cmp-0a27f82-full`), with no outbound calls. Browser run 49962397212 at `5e034e3`: Bird journey 88/88
(the 87 before and the scan check), with no page errors, console errors or external requests;
`batch1-ads-browser-journey` and `jassim-ads-plan-browser-journey` passed.

## 29. Sixth automated review of PR #8 (Graphify), fixed in `aa76eef`

The review of `c28a2f5` posted eight findings. Each was checked against the code. The tests came
first, alone, in `ac20a9d`, on the unchanged code: JB-21, JB-22, JB-23 and JB-24 fail there (log
`r6-fail-before-bird`, «Missing expected rejection» for the first three, the inherited rates for JB-24).

| Finding | Verdict | Fix and test |
|---|---|---|
| An attempt can be WON or SOLD_OUT while marked incorrect | real at the database (the application writes them consistently) | migration 0109 `bird_attempts_result_valid`: WRONG exactly when incorrect, WON exactly when the attempt names its reward (JB-21) |
| `bird_attempts.reward_id` has no foreign key (reported twice, on the schema and on 0103) | real at the database | 0109 `bird_attempts_reward_fk`; the reward row is written first in the same transaction (JB-21) |
| The cash confirmation time is not tied to the cash state | real at the database | 0109 `bird_rewards_cash_confirmed_valid`: a time exactly in USER_CONFIRMED, none in NONE or MERCHANT_MARKED_PAID; PROVIDER_VERIFIED, which nothing writes, is left free (JB-22) |
| A reward's and a contact's merchant are not tied to the campaign's | real at the database | 0109: `bird_rewards_campaign_seller_fk` to bird_campaigns (id, seller_id), and `bird_reward_contacts_reward_fk` tying the contact's reward, campaign, merchant and winner to the reward's own row, each backed by a unique index (JB-23) |
| A stored policy version without exchange rates inherits the unconfirmed sandbox rates | real: a charge locked at version N could name a rate version N does not hold | a stored version now carries only the rates it sets; with no stored version the v0 sandbox rates still apply. A market whose stored version sets none refuses a foreign wallet (NO_RATE, no charge) until the commercial admin adds rates (JB-24) |
| An unlimited prize with no kind passes the check (on 0103) | already fixed in `5e034e3` by 0108 (JB-20) | none |
| A title match outside the time window is offered with the time match | not changed: deliberate | the union only ever produces AMBIGUOUS, so the seller chooses; nothing is picked or charged from it, and dropping either signal would resolve «the sofa I posted yesterday» to yesterday's other listing without asking |

Migration 0109 rollback: drop the five constraints (`bird_attempts_result_valid`,
`bird_attempts_reward_fk`, `bird_rewards_cash_confirmed_valid`, `bird_rewards_campaign_seller_fk`,
`bird_reward_contacts_reward_fk`), then the two indexes (`bird_campaigns_id_seller_unique`,
`bird_rewards_contact_key_unique`). No row changed. The two unique indexes are built without
CONCURRENTLY and briefly lock `bird_campaigns` and `bird_rewards` for writes; both tables are new in
this PR and empty in Acceptance and Production. It was applied only to disposable local databases.

Evidence at `aa76eef`: typecheck clean. Bird suites alone: `jassim-bird` 24/24,
`jassim-bird-conversation` 7/7, `jassim-bird-phase-c` 5/5, `jassim-bird-pricing` 9/9,
`development-tls` 7 passed (live TLS skipped as before), `readiness` 16/16 (log `r6-after-bird`).
Full combined chain: 36/40 suites, 372 passing, failing only the same 4 files and 12 tests as the
baseline (log `cmp-aa76eef-full`), with no outbound calls. Browser run 49969629699 at `aa76eef`:
Bird journey 88/88, with no page errors, console errors or external requests.

## 30. Seventh automated review of PR #8 (Graphify), fixed in `71386bf`

The review of `09050a5` posted six findings. Each was checked against the code. The tests came
first, alone, in `56b3b7f`, on the unchanged code: JB-25 and W-11 fail there, and the conversation
suite does not build because the stats helper does not exist yet (log `r7-fail-before`).

| Finding | Verdict | Fix and test |
|---|---|---|
| A switch to a cash prize can keep an amount stored under another kind | real | an amount is stored only for CASH and cleared for every other kind; a switch to CASH takes the amount only from that edit, so a stale value is refused with CASH_VALUE (JB-25) |
| The stats answer turns any failure into «no results yet» | real | `statsOrNone` returns «no results» only for a missing campaign (404) and raises every other failure (JBC-09) |
| «أضف السؤال الثالث» ignores the number | real | an add verb with a number inserts the question at that place; the old question moves down, nothing is replaced, a gap is refused with STAGE_GAP; «أضف سؤال» without a number still appends (JBC-08) |
| The wallet sells a catalog product outside its effective dates | real | the payment applies the catalog's own effective-date test at the moment of payment and refuses with PRODUCT_CHANGED, nothing charged (W-11) |
| `creditSplit` can return null after the balance check | not changed: unreachable | it returns null only when the balance is short, which is refused with INSUFFICIENT earlier under the same lock; the throw stays as a guard |
| PROVIDER_VERIFIED is exempt from the cash-time check | not changed: deliberate | nothing writes that state; the provider path is not built here, and its own time and check come with it |

No migration. Evidence at `71386bf`: typecheck clean. `jassim-bird` 25/25,
`jassim-bird-conversation` 9/9, `jassim-ads-wallet` 11/11, `jassim-bird-phase-c` 5/5,
`jassim-bird-pricing` 9/9 (log `r7-after`). Full combined chain: 36/40 suites, 376 passing, failing
only the same 4 files and 12 tests as the baseline (log `cmp-71386bf-full`), with no outbound calls.
Browser run 49975980099 at `71386bf`: Bird journey 88/88, with no page errors, console errors or external requests.

## 31. Eighth automated review of PR #8 (Graphify), fixed in `38e17cb`

The review of `0b5d5ca` posted seven findings. Each was checked against the code. The tests came
first, alone, in `4623b92`: JB-26, JBC-10, REF-20 and REF-21 fail there (log `r8-fail-before`).

| Finding | Verdict | Fix and test |
|---|---|---|
| A round on screen stays playable after its campaign ends | real | serving runs an open round through the checks an answer meets; a round that fails them ends as the merchant's (no cooldown) and another campaign is served (JB-26) |
| The cash amount is the first number in the prize line | real | the amount is the number beside the currency word, or the line's only number; several bare numbers give no amount (JBC-10) |
| «أول مرة» is read as a pick from the shown list | real | ordinals that count occasions («أول مرة», «ثاني مرة», «first time») are not a pick; «الأول» and «first one» still are (REF-20) |
| «N days» matches inside other phrases | partly real: the DAYS path already strips «days ago»; the EXTEND path did not | an extend request reads its length without the when-published phrases, and «a/one day» is one day (REF-21) |
| A date with separators is refused as a phone number | not changed: deliberate | Kuwaiti numbers are 8 digits, so the floor stays; a date exemption would pass landlines shaped like dates |
| PROVIDER_VERIFIED is exempt from the cash-time check (repeat) | not changed: deliberate | the schema comment now says what the exemption is for |
| The paid window starts at payment while a creative waits for review | held for the owner | a choice about money: start at approval, refuse payment until approval, or return unused days |

No migration. Evidence at `38e17cb`: typecheck clean. `jassim-bird` 26/26,
`jassim-bird-conversation` 10/10, `ads-listing-reference` 21/21, `ads-lifecycle-intent` 5/5,
`jassim-bird-phase-c` 5/5, `jassim-ads-card-continuity` 10/10 (logs `r8-after`, `r8-after-ref`). Full
combined chain: 36/40 suites, 380 passing, failing only the same 4 files and 12 tests as the baseline
(log `cmp-38e17cb-full`), with no outbound calls. Browser run 49982647448 at `38e17cb`: Bird journey
88/88, with no page errors, console errors or external requests.

## 32. Ninth automated review of PR #8 (Graphify), fixed in `1ba0d05`

The review of `eaa00c0` posted six findings. Each was checked against the code. The tests came
first, alone, in `13324c4`: JB-27 and JB-28 fail there (log `r9-fail-before`).

| Finding | Verdict | Fix and test |
|---|---|---|
| An invalid stored policy version falls back to v0 and its sandbox exchange rates | real | the fallback keeps the v0 prices but no exchange rates, so a foreign wallet is refused until a valid version sets its rate (JB-27) |
| A whitespace-only hint is refused as empty | real | a blank hint is left out, as an unused answer slot is (JB-28) |
| The reward sheet keeps the "saved" note when another reward opens | real | the note is cleared with the pass and the code image; no component test harness, browser run 88/88 |
| The stop/cancel check loads the whole result set | real, minor | it reads only the `query` column; no behaviour change |
| The winners fallback can read a prize amount | not changed: not reproduced | a number directly before the prize noun counts prizes in Arabic («20 جائزة»); an amount is read beside its currency |
| `paused_at` is not tied to the status by a check | not changed | one writer sets both; ENDED keeps the pause time as history, so a two-way check would break `settleEnded`; a migration for a P3 is out of proportion |

No migration. Evidence at `1ba0d05`: typecheck clean. `jassim-bird` 28/28,
`jassim-ads-conversation-integration` 17/17, `jassim-bird-conversation` 10/10 (log `r9-after`). Full
combined chain: 36/40 suites, 382 passing, failing only the same 4 files and 12 tests as the baseline
(log `cmp-1ba0d05-full`), with no outbound calls. Browser run 49988610462 at `1ba0d05`: Bird journey
88/88, with no page errors, console errors or external requests.

## 33. Tenth automated review of PR #8 (Graphify), fixed in `497666d`

The review of `cf057d6` posted three findings. The tests came first, alone, in `2870aaf`: JB-29 and
JB-30 fail there (log `r10-fail-before`).

| Finding | Verdict | Fix and test |
|---|---|---|
| More winners on a sold-out campaign whose paid window has ended set it back to ACTIVE | real | the revival happens only while the paid window is open (JB-29) |
| Approving a paused, already-paid campaign again reports ACTIVE | real | a repeat charges nothing and reports the real state: PAUSED, EXHAUSTED or ENDED (JB-30) |
| Eight digits, such as a date, are refused as a phone number | not changed: repeat of round 8 | Kuwaiti numbers are 8 digits; a date exemption would pass numbers written like dates |

No migration. Evidence at `497666d`: typecheck clean. `jassim-bird` 30/30, `jassim-bird-phase-c` 5/5,
`jassim-bird-conversation` 10/10 (log `r10-after`). Full combined chain: 36/40 suites, 384 passing,
failing only the same 4 files and 12 tests as the baseline (log `cmp-497666d-full`), with no outbound
calls. Browser run 49995836813 at `497666d`: Bird journey 88/88, with no page errors, console errors or
external requests.

## 34. The same review's other seven findings, fixed in `40ac56f`

The review of `cf057d6` also posted seven findings on other files. The tests came first, alone, in
`e3c8e52`: JB-31, JBC-11, W-12 and CP-10 fail there (log `r10b-fail-before`).

| Finding | Verdict | Fix and test |
|---|---|---|
| A decimal prize («2.5 دينار») is read as 5 | real | the decimal point between digits survives normalisation; 2.5 is 2.500 (JBC-11) |
| An attempt can point at another player's or campaign's reward | real | migration 0110: composite FK on (reward, campaign, player) over a new unique key (JB-31) |
| A retried wallet authorisation calls a paused campaign live | real | the replay returns the campaign's current state and the reply names it (W-12) |
| A click made at once after the ad is shown is charged | real | the attribution token carries the time the ad was served; the click is CLICK_TOO_SOON and not charged (CP-10) |
| The QR scan stops on its first frame before the video mounts | real | the loop waits for the video while its own stream is live; browser run covers it |
| No stored policy row applies the sandbox rates | not changed | deliberate and asserted by JB-24; sandbox wallet only; the owner confirms rates before live money |
| Doubled backslashes in the hide-card pattern | not changed: not a bug | the template literal yields `\s`; checked against English and Arabic phrasings |

Migration `0110_jassim_bird_attempt_reward_owner` adds `bird_rewards_owner_key_unique` and
`bird_attempts_reward_owner_fk` (added NOT VALID, then validated). Rollback: drop the foreign key, then
the unique index. Applied only to the disposable loopback database.

Evidence at `40ac56f`: typecheck clean. `jassim-bird` 31/31, `jassim-bird-conversation` 11/11,
`jassim-ads-wallet` 12/12, `jassim-ads-cpc-wallet` 10/10, `jassim-bird-phase-c` 5/5,
`jassim-ads-conversation-integration` 17/17, `readiness` 16/16, `development-tls` 7 passing with its
live TLS check skipped as before (log `r10b-after`). Full combined chain: 36/40 suites, 388 passing,
failing only the same 4 files and 12 tests as the baseline (log `cmp-40ac56f-full`), with no outbound
calls. Browser run 49998278692 at `40ac56f`: Bird journey 88/88, with no page errors, console errors or
external requests.

## 35. Owner's decision on a physical prize's shared number, in `e16d43e`

The owner decided on 2026-12-18: the box starts with the number the winner registered with, and the
winner may change it to any number they want. This answers the fifth review's open point (a winner can
send a number that is not their own): that is allowed by the owner's rule. The test came first, alone,
in `5b27d91` (JBC-06, log `r11-fail-before`).

- The box already started with the registered number (`suggestedPhone`); unchanged.
- The consent now names "the number written here", not "my number", and its version is 2.
- The field reads "contact number (your registered number, which you can change)".

No migration. Evidence at `e16d43e`: typecheck clean. `jassim-bird-phase-c` 6/6 (the test is named JBC-06 since `4a84b0c`; it was committed as a second JBC-04), `jassim-bird` 31/31,
`jassim-bird-conversation` 11/11 (log `r11-after`). Full combined chain: 36/40 suites, 389 passing,
failing only the same 4 files and 12 tests as the baseline (log `cmp-e16d43e-full`), with no outbound
calls. Browser run 50234527114 at `e16d43e`: Bird journey 88/88, with no page errors, console errors or
external requests.

## 36. Bird records in the privacy export and on account deletion, in `d062438`

The test came first, alone, in `85c22fd` (BP-01..04, all four failing for the expected reasons: no
Bird section in the export, the shared number kept, the campaign still active).

- **Export:** `buildPersonalDataExport` gains a `jassimBird` section: the rounds shown to the user, their
  answers, their prizes (never the prize token or pickup code, not even hashed), the numbers they shared
  and the Bird campaigns they run. The privacy summary counts the campaigns they played. An advertiser's
  export never holds a winner's number; `withheld` lists `jassimBird.winnerContacts` with the reason.
- **Deletion** (`eraseBirdDataForDeletedAccount`, called inside `deactivateOwnAccount`): every number
  the user shared, and every number shared with them as an advertiser, is erased with reason
  `ACCOUNT_DELETED`; their typed answers are emptied; their open rounds end. An advertiser's live
  campaigns end (drafts are cancelled) and the rounds open on them end. Prize and campaign rows stay,
  so stock and counts stay consistent.
- **Migration 0113** adds `ACCOUNT_DELETED` to `bird_reward_contacts_reason_valid` and
  `bird_exposures_end_reason_valid`. Rollback: the reason values must first be rewritten (for example
  to `WITHDRAWN` and `CAMPAIGN_ENDED`), then the two checks re-created without it.
- **Retention policy** gains a line for Jassim Bird play.
- **Limitation:** a deleted advertiser's prizes that were won and not yet collected stay `ISSUED`; the
  winner keeps the pass, but there is no longer anyone to hand it over.

Evidence at `d062438`: typecheck clean. `jassim-bird-privacy` 4/4, `jassim-bird` 31/31,
`jassim-bird-phase-c` 6/6, `readiness` 16/16, `development-tls` 8/8, `closure-privacy` 12/12,
`closure-notifications` 7/7, `wave09-policy-consent-compliance` 19/19, `catalog-import-lifecycle` 5/5,
`connect-partners` 31/31, `same-origin-web` 16/16, `w06-d16-adversarial` 19/19, all with no outbound
calls (log `r17`). Four older suites that also touch deletion fail on this branch and fail with the
same tests and the same messages on the unchanged parent `88a0819` (logs `r17` and `r17b`):
`wave3-acceptance` (5), `block-c-acceptance` C23, `block-d-acceptance` D21 and D16,
`block-e-acceptance` E34. Browser run 50243978977: Bird journey 88/88.
