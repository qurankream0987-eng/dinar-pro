# JassimAI 1.0: Production Release and Rollback Plan

**Current Production [V]:**
- Railway project (Owner Railway project).
- Production deployment (Railway Production deployment; ID in Owner records), running `ca942a87fc736a92855109c7ec8170b528a5fdbb`.
- Code through migration 0079.

**Precondition.** No real customers are using the system during these tests. The Owner confirms this at step 0.

## 1. Gates (all required)

| Gate | Condition |
|---|---|
| G-18 | Passed; evidence attached |
| G-17 | Rehearsal passed. Rollback of code and data was proven. |
| Owner | **G-REL** approval of the release SHA in writing |
| Backup | A fresh Production DB backup and an object-storage snapshot were taken and **verified restorable** (G-17 §6 procedure, repeated on the fresh backup) |
| Environment diff | Variable **names** to add are listed, and the Owner enters values. No secret is printed. No change outside JassimAI services. |

## 2. Flag state at release

| Flag | Value |
|---|---|
| `DINAR_DEAL_PAYMENTS` | **false** |
| `DINAR_JASSIM_ADS` | **false** |
| `DINAR_JASSIM_ADS_PAYMENTS` | **false** |
| `DINAR_CONNECT_LIVE_CALLS` | **false** |
| Whop | not configured |
| `DINAR_SELLER_CLASSIFICATION` | false |
| `BDINAR_COMMERCE_MODE` | unset (contact-first) |
| `DINAR_PHONE_VERIFICATION_MODE` | `DEFERRED_WITH_VERIFIED_EMAIL` |
| SMS provider | none |
| `DINAR_EMAIL_SIGNUP` | true **after** the G-20 auth checks; false at deploy |
| `DINAR_DEAL_TERMS` | true after G-20 |
| `DINAR_MERCHANT_POLICIES`, `DINAR_CATALOG_IMPORT` | per G4 |
| `DINAR_PUSH` | true after G-20 |
| `DINAR_AI_STREAMING` | true |
| `DINAR_AI_AGENT_LOOP` | per G-08 |
| `DINAR_WEB_SEARCH_ENABLED` | per G-AI2 |
| `BDINAR_BLOCK_MODEL_CALLS` | `1` until G-AI1; then the Owner removes it and sets the Gemma configuration (G-04) |

## 3. Release steps

0. The Owner confirms there are no real customers. Announce a maintenance window.
1. **Record the rollback point:**
   - current deployment ID (Railway Production deployment ID, Owner records);
   - SHA `ca942a8`;
   - backup ID;
   - the migration ledger count (expected 0079).
2. Tag the release commit: `jassimai-1.0-rc<N>`. Push the tag and the release branch (**Owner-approved**).
3. Point the Railway Production service source at the tag or SHA. **This is an Owner-approved environment change.**
4. Migrations 0080 → 0089 run through `migrate-release.mjs` (forward-only, additive). Watch the durations from G-17. Abort if a lock runs more than 3× its rehearsal time.
5. Deploy. Wait for `/healthz` to return 200, then `/readyz` to return 200 (phone deferred, migrations applied).
6. **Identity check:**
   - the running build reports the release SHA (version endpoint or deployment metadata);
   - it equals the tag;
   - the ledger count is 0089.
7. Run the smoke tests (§5 A, mock-free but model-free if G-AI1 is not approved).

## 4. Rollback

| Trigger | Action |
|---|---|
| Readiness stays 503 for more than 10 minutes; smoke failure; critical log error; data integrity alarm | **Code rollback:** redeploy `ca942a8` (proven in G-17 to boot on the migrated schema). Migrations stay (additive). |
| Data corruption | **Data rollback:** restore the step-0 backup to a new database and point the service at it (Owner-approved). Rehearsed in G-17. |
| Model misbehaviour | The Owner sets `BDINAR_BLOCK_MODEL_CALLS=1`. The app stays deterministic. |
| One feature misbehaves | Turn its flag OFF |

**Never:**
- drop a migration;
- edit the ledger;
- force-push.

## 5. Production acceptance (G-20)

**Test identities:**
- Accounts are created only for the test, with names and emails prefixed `jai10-qa-` and addresses on the Owner's test domain or inbox.
- Phone numbers come from a documented test range.
- Every record created is listed in `evidence/G-20-created.jsonl` (table, ID).
- **No real customer data is read beyond counts.**
- **No financial action is taken.**

**Checks:**

- **A. Without a model:**
  - health and readiness;
  - signup by email code, using a real Resend email to the test inbox;
  - login and logout;
  - password reset;
  - session revocation;
  - create a listing (photo and consented phone);
  - search and compare;
  - contact the seller;
  - a non-financial deal agreement with dual approval;
  - a sale confirmation by both parties;
  - driver discovery;
  - push to the Owner's test device;
  - confirm that payments, Ads and Connect endpoints return 404 or disabled.
- **B. With the model** (only if G-AI1 is approved):
  - 20 real multi-turn conversations covering general questions, compound plans, tool use, comparison and Arabic dialects;
  - record the served model per turn (must be Gemma 4 on the pinned provider);
  - record TTFT and total latency, and the spend.
- **C.** Logs for 60 minutes: 0 critical errors; no secret in the logs.
- **D.** Report mock results, live deterministic results and live model results **separately**.

## 6. Cleanup (must be proven)

1. Delete or anonymise every record in `G-20-created.jsonl`, in reverse dependency order, through application services or a reviewed SQL script that **filters by the listed IDs only**.
2. Revoke the test sessions and push tokens. Delete the uploaded test images from object storage.
3. **Proof:** before and after counts per table for the listed IDs (after = 0), and a search for the `jai10-qa-` prefix returning 0.
4. No bulk deletes without an ID filter. No other data is touched.
