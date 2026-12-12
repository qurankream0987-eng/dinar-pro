# Memory in this task

The turn is stateless between process calls. Each request carries what the conversation holds:

- draft: campaignType, subjectId, subjectTitle, slot, days, productIds
- stage: ADVERTISER_SETUP -> CREATIVE_DRAFT -> CREATIVE_REVIEW -> CAMPAIGN_READY
- pendingStop: the campaign a confirm may stop, or null
- productionAction: what the production resolver returned for this sentence

Never ask for a fact that is already in the draft. Never act on a pending request that is not in
pendingStop.
