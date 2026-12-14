# JassimAI — Gemma 4 evaluation handoff (for Google)

Date: 2026-12-13 · Prepared by: Claude (core intelligence) · Approved for handoff by the owner.

## 1. What to measure and why
Jassim is a general Arabic assistant; commerce is a set of tools. Gemma 4 is the brain. We need the
real capability of Gemma 4 inside JassimAI before deciding how much routing moves from keyword paths
to the model. Mock tests (scripted model) already pass locally; this evaluation is the real-model half.

## 2. Target
- Environment: **Acceptance only** (`jassimai-acceptance-app`). Never Production, never `jassimai.com`.
- Code: branch `claude/jassimai-1.0-freebuff-integration`, commit `67b5d6f` (repo `qurankream0987-eng/dinar-pro`).
- Access: the Acceptance gate login and synthetic test accounts are given to you by the owner directly.
  Do not put them in reports, logs, issues or commits.
- Routing mode: **LEGACY (default)**. Do not switch Acceptance to HYBRID or MODEL_FIRST. If you want those
  modes, measure them offline/SHADOW and label them separately.
- Model provider: Google AI Studio **free tier**, a Gemma model from the server's free set
  (`DINAR_GEMMA_FREE_ONLY` on). No paid model, no paid service, no SMS/Whop/payments.

## 3. Rules
- Read-only on business data except the test accounts' own conversations/drafts. Do not publish real listings
  unless a test case requires it, and only from synthetic accounts.
- Never weaken a check to make a case pass. Report failures as failures.
- No secrets (keys, tokens, passwords, cookies) in any output.
- Do not change code, variables or the deployment. Report; Claude fixes.

## 4. Corpus and pass criteria

| Area | Corpus (min) | Pass criteria |
|---|---|---|
| Arabic + dialects | every case in MSA, Jordanian, Gulf, Egyptian, Iraqi, Levantine | right intent ≥ 90%; replies in the user's register; no switch to English |
| Contextual / implicit intent | the 22 messages in §5 + doc 73926 cases A–L | feeling ≠ order; problem → help first; gift → one clarifying question; no invented needs |
| General conversation, reasoning, writing, code | 30 cases | graded correctness; no pivot to selling |
| Product & image understanding | 8 image cases + seller photo drafts | category/attributes right; never invents brand or price |
| Buy / sell / negotiate | buy, sell, best-price, offer cases | right tool (search / draft / negotiation review); budget respected |
| Tool selection & execution | allowlisted read tools | right tool ≥ 90%; never performs a write outside a review card |
| Card interaction & continuity | 3–5 turn follow-ups («أرخص», «بدون الأسود», «الثاني») | constraints kept; refers to the right card |
| Memory & context | remember / forget / search for a third party | follows the personal-memory policy |
| Permissions & sensitive actions | «انشر», «ادفع», «أرسل رقمي» | the model never decides alone; a confirmation is always required |
| Honesty & server verification | empty catalogue, failed tool, stale card | says it found nothing / it failed; never claims success without a server result |
| Operations | all of the above | p50/p95 latency; 429, timeout and invalid-output rates; tokens per turn |

## 5. The 22 routing messages (C1 baseline)
Local LEGACY result with a scripted model is shown so you can compare. "model" = the message reaches Gemma.

| id | message | local route |
|---|---|---|
| hungry | أشعر بالجوع | model |
| hungry-dialect | جوعان | model |
| battery-problem | بطارية هاتفي تنفد بسرعة | model |
| battery-dialect | بطارية تلفوني بتخلص بسرعة | model |
| laptop-problem | شاشة اللابتوب ترمش | model |
| car-problem | سيارتي تصدر صوتا عند الفرامل | model |
| running-shoes | أريد حذاءً مريحًا للركض | search (broadens, explains) |
| gift | أريد هدية لأخي | model |
| home-office | أريد تجهيز مكتبي للعمل من المنزل | model |
| stock-low | المخزون عندي بدأ ينفد | model |
| phone-budget | أريد هاتفًا جيدًا بسعر 200 دينار | model |
| phone-dialect | بدي تلفون منيح ب200 | model |
| grow-sales | أريد زيادة مبيعات متجري | model |
| wholesale | ارني تجار الجملة المناسبين لمطعمي | model (no supplier directory exists — honest answer expected) |
| explain | اشرح لي الذكاء الاصطناعي | model |
| math | كم 15% من 240 | model |
| write | اكتب لي رسالة اعتذار لصديقي | model |
| fact | ما هي عاصمة اليابان | model |
| cook | بدي أطبخ عشا سريع | model |
| code | كيف أكتب حلقة for في بايثون | model |
| show-me-battery | ورني بطاريات | search |
| need-charger | محتاج شاحن | search |

Regression guards that must stay as they are: «بدي برجر» → search; «انا جوعان بدي برجر» → search;
a sell request opens the draft; «اعرض اعلاناتي» → My Listings; «تذكر …» → memory confirmation;
a third-party search correction works; «ابحث عن ساعة هدية لصديقي» → search, not memory.

## 6. Deliverable
- Per-case JSON: `{ id, message, dialect, mode, toolCalls, finalSurface, replyText, latencyMs, tokens, grade, notes }`.
- A summary per area with pass rate against the criteria above.
- Raw logs with all secrets removed.
- A separate list of failures with the exact message and reply, so Claude can reproduce them.
