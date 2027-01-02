import { z } from "zod";
import { CONVERSATION_SURFACE_FAMILIES } from "@workspace/api-zod/conversation-runtime";

/** Commercial surface allowlist and payload contract; the card itself loads on demand. */
export const COMMERCIAL_SURFACES = CONVERSATION_SURFACE_FAMILIES.commercial;
const text = z.string().max(700).refine(s => !/sk-[\w-]+|dnr_[\w-]+|\b(?:api.?key|cookie|token|otp|cvv|iban)\b|[-+]?\d{1,3}\.\d{4,}/i.test(s));
const count = z.number().int().nonnegative();
const Balance = z.object({availableLabel:text,promoLabel:text.optional(),reservedLabel:text.optional(),spentLabel:text.optional(),statement:text.optional()});
export const Product = z.object({id:text.optional(),name:text,productTypeLabel:text,priceLabel:text,durationDays:count,currencyCode:text, minBudgetLabel:text.optional(),unitChargeLabel:text.optional(), subscriberDiscountNote:text.optional(), refundPolicyLabel:text.optional(),bundleItems:z.array(z.object({productTypeLabel:text,units:count,durationDays:count})).max(24).optional(),businessEntitlements:z.array(text).optional()});
const Review = z.object({product:Product.optional(),plan:Product.optional(),listing:z.object({title:text}).optional(),amountLabel:text.optional(),budgetLabel:text.optional(),balanceAfterLabel:text.optional(),sufficient:z.boolean().optional(),failure:text.optional(),missingLabel:text.optional(),disclosure:text.optional(),pitch:text.optional(),privacyNote:text.optional(),refundNote:text.optional(),renewalNote:text.optional(),rankNote:text.optional(),startNote:text.optional(),endNote:text.optional()});
const Campaign = z.object({listingTitle:text,effectiveStatus:text,productTypeLabel:text.optional(),status:text.optional(),priceLabel:text.optional(),budgetLabel:text.optional(),spentLabel:text.optional(),remainingLabel:text.optional(),qualifiedImpressions:count.optional(),qualifiedEngagements:count.optional(),ordersAttributed:count.optional(),conversionRate:text.optional()});
/** D1: a public plan exactly as the server defines it (no price is computed on the client). */
const PublicPlan = z.object({planCode:z.enum(["DINAR_GO","DINAR_PRO","DINAR_BUSINESS"]),name:text,description:text,features:z.array(text).max(4),statusLabel:text,referencePriceLabel:text,marketPriceLabel:text.nullable(),requiresVerifiedBusiness:z.boolean(),eligible:z.boolean(),eligibilityNote:text,current:z.boolean()});
/** D2: the DINAR Business card; status, documents and actions come from the business authority. */
const BUSINESS_ACTION_KINDS = ["SEND","FORM","UPLOAD","PUBLISH"] as const;
const Business = z.object({
  brand:z.literal("DINAR BUSINESS"),id:z.string().uuid(),focus:z.enum(["OVERVIEW","INFO","UPLOAD","STATUS","CONNECT"]),
  displayName:text,legalName:text.nullable(),legalFormLabel:text.nullable(),marketLabel:text,categoryLabel:text,city:text.nullable(),registrationNumberLast4:text.nullable(),
  status:z.enum(["DRAFT","DOCUMENTS_REQUIRED","PENDING_REVIEW","VERIFIED","REJECTED","SUSPENDED"]),statusLabel:text,verified:z.boolean(),publicationStatus:z.enum(["UNPUBLISHED","PUBLISHED"]),revision:count,
  missingInfo:z.array(text).max(8),requirements:z.array(z.object({labels:z.array(text).max(6),kinds:z.array(text).max(6),satisfied:z.boolean()})).max(6),
  documents:z.array(z.object({id:z.string().uuid(),kindLabel:text,status:text,scanStatus:text,scanLabel:text})).max(12),
  actions:z.array(z.object({key:text,label:text,kind:z.enum(BUSINESS_ACTION_KINDS),message:text.optional()})).max(12),
  salesNote:text,lastDecisionReason:text.nullable(),readiness:z.object({scanner:z.enum(["REGISTERED","NOT_CONNECTED"]),note:text}),
  integrations:z.object({adaptersAvailable:z.array(text).max(8),requests:z.array(z.object({kindLabel:text,systemName:text,statusLabel:text})).max(10),note:text}).optional(),
  privacyNote:text,honestyNote:text.nullable(),
});
export type BusinessCardPayload = z.infer<typeof Business>;
export type PublicPlanPayload = z.infer<typeof PublicPlan>;
const PlacementOptionSchema = z.object({productId:text,placement:text,where:text,name:text,description:z.string().max(300),productTypeLabel:text,pricingUnit:z.enum(["PERIOD","DAY"]),unitPriceLabel:text,priceMinor:count,defaultDays:count,minDays:count,maxDays:count,pricingVersion:count,available:z.boolean(),reason:text.optional()});
const CampaignPlanSchema = z.object({available:z.boolean(),reason:text.optional(),subject:z.object({kind:z.enum(["LISTING","STORE","CONNECT_CARD"]),id:text,title:text,imagePath:z.string().max(600).nullable().optional()}).optional(),providerName:text.optional(),options:z.array(PlacementOptionSchema).max(16),suggestions:z.array(z.object({productIds:z.array(text).max(10),reason:text})).max(3)});
export type CampaignPlan = z.infer<typeof CampaignPlanSchema>;
const Counts = z.object({impressions:count,clicks:count,engagements:count,orders:count,ordersPartial:z.boolean().optional()});
const Report = z.object({impressions:count,clicks:count,invalidClicks:count,validClicks:count,ctrPercent:z.number().min(0).max(100),spendMinor:count,spendLabel:text.nullable(),daily:z.array(z.object({dayNumber:count,day:text,impressions:count,clicks:count,invalidClicks:count,spendLabel:text.nullable()})).max(400)});
const PlacementCampaignSchema = z.object({campaignId:text,subjectKind:text,subjectTitle:text,subjectImage:z.string().max(600).nullable().optional(),status:text,statusLabel:text,paymentNote:text,totalLabel:text,refundReviewLabel:text.nullable(),adCopy:z.string().max(300),placements:z.array(z.object({placement:text,where:text,name:text,status:text,statusLabel:text,note:text,days:count,priceLabel:text,startsAt:text.nullable(),expiresAt:text.nullable(),remainingDays:count.nullable(),impressions:count,clicks:count,engagements:count,orders:count.nullable(),ordersNote:text.optional()})).max(10),totals:Counts,previous:Counts.nullable(),report:Report.nullable().optional(),advice:z.array(text).max(6),createdAt:text});
export type PlacementCampaignResult = z.infer<typeof PlacementCampaignSchema>;
const schema = z.object({
  view:z.enum(COMMERCIAL_SURFACES),paymentMode:z.enum(["TEST_NO_TRANSFER","SIMULATION_ONLY"]),liveProviderPayments:z.boolean().optional(),
  notice:text.optional(),step:text.optional(),pitch:text.optional(),privacyNote:text.optional(),
  action:z.object({type:text,status:z.enum(["PENDING","CONFIRMED","CANCELLED","EXPIRED","REJECTED"]),statusLabel:text}).optional(),
  balance:Balance.optional(),monthSpentLabel:text.optional(),history:z.array(z.object({label:text,amountLabel:text})).max(24).optional(),
  products:z.array(Product).max(24).optional(),plans:z.array(Product).max(24).optional(),product:Product.optional(),listing:z.object({title:text}).optional(),listings:z.array(z.object({title:text})).max(24).optional(),
  review:Review.optional(),topup:z.object({amountLabel:text,balanceAfterLabel:text,statement:text.optional(),verificationNote:text.optional()}).optional(),
  entitlements:z.array(z.object({productTypeLabel:text,unitsRemaining:count,status:text})).max(48).optional(),
  promotion:Campaign.optional(),campaigns:z.array(Campaign).max(24).optional(),
  pulse:z.object({status:text,message:text,windowLabel:text,disclaimer:text,insights:z.array(z.object({title:text,demandLabel:text,unmetLabel:text,supplyLabel:text,ratioLabel:text,priceRangeLabel:text.nullable().optional(),trendLabel:text,canActivateDemandCapture:z.boolean().optional()})).max(24)}).optional(),
  status:z.object({status:text,statusLabel:text,planName:text.optional(),priceLabel:text.optional(),currentPeriodEnd:text.nullable().optional(),entitlementLabels:z.array(text).optional(),renewalNote:text.optional(),note:text.optional()}).optional(),
  usage:z.object({tierLabel:text,provisional:z.boolean(),renewsAtLabel:text,resources:z.array(z.object({key:text,label:text,used:count,limit:count,remaining:count,percent:count.nullable(),included:z.boolean()})).max(8),tokens:z.object({used:count,limit:count,percent:count.nullable()}),premiumTrial:z.object({eligible:z.boolean(),enabled:z.boolean(),limit:count,used:count,inProgress:count,remaining:count,status:z.enum(["NOT_ELIGIBLE","DISABLED","AVAILABLE","EXHAUSTED"])}).optional(),exhaustedLabels:z.array(text).max(8),platformPaused:z.boolean(),providerStatus:z.enum(["AVAILABLE","NOT_CONFIGURED"]),costNote:text,essentials:text,extras:z.object({listings:z.object({limit:count,left:count}).optional(),topupLeft:text.optional(),offers:z.array(z.object({product:z.enum(["VOICE_TOPUP","EXTRA_LISTINGS"]),title:text,priceLabel:text,includes:text,validity:text})).max(4),suggestion:text.optional(),upgrades:z.array(z.enum(["Go","Pro"])).max(2).optional(),card:z.object({label:text.optional()}).optional(),focus:z.enum(["VOICE_TOPUP","EXTRA_LISTINGS"]).optional()}).optional()}).optional(),
  aiPlans:z.object({provisional:z.boolean(),tiers:z.array(z.object({tier:text,label:text,current:z.boolean(),priceLabel:text.nullable(),priceConfigured:z.boolean(),benefits:z.array(text).max(6).optional(),allowances:z.array(z.object({key:text,label:text,value:count})).max(8),tokens:count,periodLabel:text.optional()})).max(3),sameCapabilities:text,billing:z.object({status:z.enum(["NOT_CONNECTED","CONNECTED"]),simulationAvailable:z.boolean(),note:text}),renewalNote:text,publicPlans:z.array(PublicPlan).max(3).optional(),publicPlansNote:text.nullable().optional()}).optional(),
  publicPlanFocus:z.array(text).max(3).optional(),
  checkout:z.object({subscriptionId:text,url:z.string().regex(/^https:\/\/[^\s]+$/).max(600),expiresAt:text,taxNote:text.optional()}).optional(),
  /** Jassim Ads Phase 2: a real promotion payment through Whop (server decides; never computed here). */
  providerPayment:z.object({providerKey:z.string().max(40),displayName:text,note:text}).optional(),
  /** One ready proposal: «روّج» or «غيّر»; `chosen` when Jassim picked the product. */
  quickPromote:z.object({chosen:z.boolean()}).optional(),
  promotionCheckout:z.object({promotionId:text,url:z.string().regex(/^https:\/\/[^\s]+$/).max(600),amountLabel:text,note:text,providerName:text.optional()}).optional(),
  /** Jassim Ads plan: copy from the listing's own facts, waiting buyers (cohort-safe), a suggested option. */
  promotionPlan:z.object({copy:z.array(text).max(5),interestedBuyers:count.nullable(),suggestedProductId:text.nullable(),note:text,insights:z.array(z.object({kind:z.enum(["REAL","TIP","LIMIT"]),text})).max(8).optional(),campaign:CampaignPlanSchema.optional()}).optional(),
  placementCampaigns:z.array(PlacementCampaignSchema).max(12).optional(),
  business:Business.optional(),
});
export type CommercialPayload = z.infer<typeof schema>;
export function normalizeCommercial(value: unknown): CommercialPayload | null { const result = schema.safeParse(value); return result.success ? result.data : null; }
export type CommercialProduct = z.infer<typeof Product>;
