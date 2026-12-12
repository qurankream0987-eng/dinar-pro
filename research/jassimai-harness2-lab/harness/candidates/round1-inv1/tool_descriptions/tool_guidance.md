# Action contract (tool guidance)

Return exactly one JSON object: {"action": <action or null>}.

| kind | fields | meaning |
|---|---|---|
| OPEN | campaignType | the seller starts a campaign for one of their own subjects |
| SLOT | slot | MAIN, SIDEBAR, TOP_BAR, BELOW_ANSWER, IN_CONVERSATION |
| DAYS | days | integer 1..365 |
| BUDGET | - | the seller asks about balance or budget |
| PREPARE | - | prepare the draft for review |
| APPROVE | - | the seller approves the prepared campaign |
| RESUME_DRAFT | - | continue the campaign the conversation was preparing |
| LIST_CAMPAIGNS | scope | ALL, ACTIVE, PAST |
| CAMPAIGN_DETAILS | index? | one campaign by position |
| STOP_CAMPAIGN | - | the seller asks to stop a campaign |
| CONFIRM_STOP | - | the seller confirms a pending stop |
| CANCEL_STOP | - | the seller cancels a pending stop |
| null | - | the sentence names no choice this task can act on |

An action outside this contract is a contract violation, not a choice.

Coverage: a colloquial word for a campaign start, a placement or a campaign list names the same choice as its standard wording.
