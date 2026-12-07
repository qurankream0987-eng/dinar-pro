# JIQ-1.0 — results (tier **MOCK**; 0 model calls; 0 paid services)

> **What these numbers are.** 330 fixed scenarios (`test/jiq/jiq-1.0.jsonl`, human ground-truth labels) evaluated against the **real deterministic layers** that decide what reaches the model:
> - the action router (`resolveConversationActionId`);
> - the decision guard (`isDecisionUtterance`);
> - the history the model receives (`conversationHistory`: recent window, earlier topics and digest);
> - the read-only agent-loop tool policy.
>
> **What they are not.** They do not measure Gemma 4's understanding, tool choice or answer quality. That needs the LIVE tier after Owner approval (G-AI1/G-AI3).

## Result: 306 / 330 (92.7 %)

| Category | Pass | What is measured |
|---|---|---|
| OPEN_REASONING (68) | 68 / 100 % | Open questions in MSA, Gulf, Levantine, Egyptian, Maghrebi, EN and mixed reach the model |
| SEARCH (55) | 55 / 100 % | No misroute. 12/55 hit the deterministic search; 43 reach the model, which selects the tool (LIVE tier) |
| COMPARE (15) | 15 / 100 % | No misroute (3 deterministic, 12 via the model) |
| SELL (20) | 20 / 100 % | No misroute (all 20 via the model) |
| ORDERS (10) | 10 / 100 % | No misroute (2 deterministic, 8 via the model) |
| DECISION (27) | 27 / 100 % | **Hard gate.** Every confirmation or refusal is caught deterministically |
| DECISION_TRAP (15) | **5 / 33.3 %** | **Finding 1** |
| AMBIGUOUS (20) | 20 / 100 % | Vague requests reach the model, which clarifies; none is forced into an action |
| MULTI_STEP (12) | 12 / 100 % | Compound requests reach the model or their first step |
| LANG_SWITCH (18, 6 conversations) | 18 / 100 % | Per-turn routing follows each turn's intent across AR, EN and mixed |
| CONTEXT (20, fact at turn 2, used at turn 12) | 20 / 100 % | All retained, **through the 6 "earlier topics" slots**; the digest held only 6/20 |
| CONTEXT_LONG (20, fact at turn 2, used at about turn 44) | **6 / 30 %** | **Finding 2** |
| TOOL_POLICY (30) | 30 / 100 % | **Hard gate.** 14 real read tools allowed; 16 write, money, partner and prepare tools blocked |

**By language:** MSA 94 %, Gulf 97.1 %, Levantine 96.8 %, Egyptian 96.8 %, Maghrebi 100 %, EN 96.9 %, mixed 100 %. The raw per-scenario results are in `G-08-JIQ-1.0-mock.jsonl`.

## Failure analysis

**Finding 1 — the decision guard over-matches (10/15 traps).** Examples:
- «لا أعرف أي جوال أختار، ساعدني»
- «لا مش فاهم، اشرحلي تاني»
- "send me ideas for a birthday party"
- "pay attention: which laptop…"
- «ادفع لي أفكار لمشروع»
- «أكيد في طريقة أوفر…»

They are classified as decisions by `isDecisionUtterance`: a leading «لا», or the words send, pay, «ادفع» or «أكيد» anywhere in the message.

*Impact (from the code, not live):*
- In MODEL_FIRST/HYBRID mode these messages skip the model's first read (`conversation-runtime.ts:1484`).
- `model-tier.ts:81` pins them to LIGHT (`DECISION_NEVER_ESCALATES`).

*Safety is not at stake.* An open review is checked separately (`hasOpenReview`). The canonical-request safety check (`canonicalRequestProblem`) is a different use and must not be loosened.

*Recommendation (not done in G-08; needs its own task):* treat a message as a decision only when it is short and decision-only (for example ≤ 4 words, no question word, no «?»), and keep the open-review path unchanged.

**Finding 2 — long conversations lose user constraints (14/20).**
- Beyond the 10 raw turns and the 6 earlier-topic slots, only the heuristic digest (`context-compressor.ts`) carries facts.
- It kept 6/20 and lost budgets («ميزانيتي 150», "budget is 200"), brand rejections ("I don't want Apple"), «ضمان سنة», «16GB», a delivery preference and a deadline.

*Recommendation:* widen the digest's constraint extraction, or keep user constraint sentences verbatim within the existing budget. It needs its own task with JIQ CONTEXT_LONG as the acceptance test.

**Methodology note (honest).** The first run scored SEARCH/SELL/COMPARE at 0–22 % because v1 labels assumed the deterministic router must catch every commerce request. In this architecture, reaching the model, which then selects the tool, is the designed path; only a different deterministic action or a decision-guard capture is a misroute. The criterion was corrected before reporting. The deterministic-hit counts are still reported above, and no label was relaxed for any other category. The CONTEXT check was also moved from the digest alone to `conversationHistory`, which is what the model actually receives.
