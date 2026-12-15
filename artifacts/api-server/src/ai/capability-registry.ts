/**
 * AI-FOUNDATION-01/02 — the one capability contract the universal DINAR intelligence runtime reads.
 *
 * A capability is never a second implementation: `canonicalService` names the existing DINAR
 * service that owns the data, permission checks and transaction. F01 advertised only three
 * read-only tools; F02 advertises every capability under its stable model tool name, with roles
 * filtered from server rows. A prepare capability still only creates a pending action: the
 * mutation runs after the actor's explicit confirmation through the canonical service.
 *
 * Actor roles are configurations of the same runtime, not separate agents:
 *   BUYER            a signed-in marketplace user
 *   SELLER           a seller/business owner acting for themselves
 *   SELLER_EMPLOYEE  a D5 delegated session; every call is re-authorized against its grant
 * Admin authority is deliberately absent: no capability grants it, and no model tool is an
 * admin capability. SELLER_EMPLOYEE is never a model actor (its deterministic path remains).
 */
import { z } from "zod";
import {
  CompareListingsInput,
  GetResourceInput,
  SearchListingsInput,
} from "./tool-registry";

export const CAPABILITY_NAMES = [
  "searchListings",
  "listingFacts",
  "compareListings",
  "readInventory",
  "readBusinessInquiries",
  "prepareInquiryReply",
  "prepareListingDraft",
  "requestPublicationReview",
  "readNegotiationStatus",
  "prepareNegotiationProposal",
  "readBuyerCart",
  "prepareCartMutation",
  "reviewCheckout",
  "readAuthorizedOrders",
  "readFulfillmentStatus",
  "searchExternalDomains",
  "searchConnectPartners",
  "searchBusinesses",
  "describeCapabilities",
  "readOwnBusinessOverview",
  "readOwnInventoryAnalysis",
  "readProactiveBusinessInsights",
  "readOwnOrderIssues",
  "prepareBusinessListingChange",
  "readOwnSellerDues",
  "readOwnAiUsage",
  "readOwnAccountStatus",
  "readOwnConnectPartnership",
  "findOwnConnectTools",
  "useOwnConnectTool",
  "proposeConnectWorkflow",
  "readPublishedPolicy",
] as const;
export type CapabilityName = (typeof CAPABILITY_NAMES)[number];

export const ACTOR_ROLES = ["BUYER", "SELLER", "SELLER_EMPLOYEE"] as const;
export type ActorRole = (typeof ACTOR_ROLES)[number];

export type CapabilityMutation = "READ_ONLY" | "PREPARE_ONLY" | "MUTATING";
export type CapabilityConfirmation = "NONE" | "USER_CONFIRMATION";
export type CapabilityIdempotency = "READ_ONLY" | "IDEMPOTENCY_KEY" | "NON_IDEMPOTENT";
export type CapabilityAudit = "REDACTED_TURN_METADATA" | "PENDING_ACTION_METADATA" | "ACTION_RECEIPT";
/** MODEL_TOOL is advertised to the model (prepare tools only propose); SERVER_ONLY stays deterministic. */
export type CapabilityAvailability = "MODEL_TOOL" | "SERVER_ONLY";

export type CapabilityDefinition = {
  readonly name: CapabilityName;
  /** Stable tool name. For SERVER_ONLY it is the canonical internal action, never a model tool. */
  readonly toolName: string;
  readonly purpose: string;
  readonly inputSchema: z.ZodTypeAny;
  readonly outputSchema: z.ZodTypeAny;
  readonly actors: readonly ActorRole[];
  /** Server-enforced permissions or ownership predicates; never supplied by the model. */
  readonly permissions: readonly string[];
  readonly mutation: CapabilityMutation;
  readonly confirmation: CapabilityConfirmation;
  readonly idempotency: CapabilityIdempotency;
  /** Model tools use the loop's clamped per-call budget; other paths use the enclosing turn deadline. */
  readonly timeoutMs: number;
  readonly audit: CapabilityAudit;
  readonly canonicalService: string;
  readonly availability: CapabilityAvailability;
  /** Roles whose configuration may call this through the model tool loop (empty when SERVER_ONLY). */
  readonly modelActors: readonly ActorRole[];
};

export const MODEL_TOOL_TIMEOUT_MS = 3_500;
export const TURN_DEADLINE_MS = 25_000;

const empty = z.object({}).strict();
const id = z.string().trim().min(1).max(200);
const uuid = z.string().uuid();
const title = z.string();
const count = z.number().int().nonnegative();

const ListingRow = z.object({
  id: z.string(),
  title,
  unitPrice: z.number().nullable(),
  currency: z.string(),
});

const capability = (definition: CapabilityDefinition) => definition;

export const CAPABILITY_REGISTRY: Record<CapabilityName, CapabilityDefinition> = {
  searchListings: capability({
    name: "searchListings",
    toolName: "searchListings",
    purpose: "Find published offers in the actor's active market with DINAR's search authority.",
    inputSchema: SearchListingsInput,
    outputSchema: z.object({
      kind: z.literal("SEARCH"),
      resultSetId: uuid,
      resourceIds: z.array(z.string()),
      listings: z.array(ListingRow),
    }),
    actors: ["BUYER", "SELLER"],
    permissions: ["marketplace.read"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "lib/marketplace-listings.searchMarketplaceListings",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  listingFacts: capability({
    name: "listingFacts",
    toolName: "getResource",
    purpose: "Retrieve the live recorded facts of one listing from a result set in this conversation.",
    inputSchema: GetResourceInput,
    outputSchema: z.object({
      kind: z.literal("RESOURCE"),
      resultSetId: uuid,
      resourceId: z.string(),
      listings: z.array(ListingRow),
    }),
    actors: ["BUYER", "SELLER"],
    permissions: ["marketplace.read", "results.owner"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "lib/marketplace-listings.searchMarketplaceListings (live revalidation)",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  compareListings: capability({
    name: "compareListings",
    toolName: "compareListings",
    purpose: "Compare two to six visible results side by side from DINAR's live records.",
    inputSchema: CompareListingsInput,
    outputSchema: z.object({
      kind: z.literal("SURFACE"),
      surface: z.literal("COMPARISON"),
      resultSetId: uuid,
      positions: z.array(z.number().int()),
      listings: z.array(z.object({ title: z.string(), isSponsored: z.boolean() })),
      rows: z.array(z.object({ label: z.string(), source: z.string(), values: z.array(z.unknown()) })),
      highlights: z.array(z.object({ label: z.string(), text: z.string() })),
    }),
    actors: ["BUYER", "SELLER"],
    permissions: ["marketplace.read", "results.owner"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "ai/buyer-turn.compareRows + lib/marketplace-listings.searchMarketplaceListings",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  readInventory: capability({
    name: "readInventory",
    toolName: "readInventory",
    purpose: "Read the seller's own offers in the active market; never another seller's catalog.",
    inputSchema: empty,
    outputSchema: z.object({
      inventory: z.array(z.object({
        listingId: z.string(),
        title,
        status: z.string(),
        pricingMode: z.string(),
        unitPrice: z.string().nullable(),
        currency: z.string(),
        inventoryMode: z.string(),
        availableQuantity: z.number().int().nullable(),
      })),
    }),
    actors: ["SELLER", "SELLER_EMPLOYEE"],
    permissions: ["business.inventory.read"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "lib/business-delegations.delegatedSellerModelContext (READ_INVENTORY) / offers by sellerId",
    availability: "MODEL_TOOL",
    modelActors: ["SELLER"],
  }),

  readBusinessInquiries: capability({
    name: "readBusinessInquiries",
    toolName: "readBusinessInquiries",
    purpose: "Read inquiries the actor is a party to, within the current market.",
    inputSchema: z.object({ limit: z.number().int().min(1).max(20).default(10) }).strict(),
    outputSchema: z.object({
      inquiries: z.array(z.object({
        inquiryId: uuid,
        listingId: z.string().nullable(),
        role: z.enum(["BUYER", "SELLER"]),
        status: z.string(),
        lastMessageAt: z.string(),
      })),
    }),
    actors: ["BUYER", "SELLER", "SELLER_EMPLOYEE"],
    permissions: ["inquiry.party"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "lib/inquiries.listInquiries / inquiryForParty",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  prepareInquiryReply: capability({
    name: "prepareInquiryReply",
    toolName: "prepareInquiryMessage",
    purpose: "Prepare one inquiry message (buyer question or seller reply) for party review; nothing is sent.",
    inputSchema: z.object({ target: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(2_000) }).strict(),
    outputSchema: z.object({
      preparedAction: z.object({ actionId: uuid, action: z.literal("SEND_INQUIRY_MESSAGE"), targetResource: z.string() }),
      resultSetId: uuid,
    }),
    actors: ["BUYER", "SELLER", "SELLER_EMPLOYEE"],
    permissions: ["inquiry.party", "business.inquiries.reply", "business.messages.send"],
    mutation: "PREPARE_ONLY",
    confirmation: "USER_CONFIRMATION",
    idempotency: "IDEMPOTENCY_KEY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "PENDING_ACTION_METADATA",
    canonicalService: "ai/action-foundation.SEND_INQUIRY_MESSAGE + lib/inquiries.submitInquiryMessage",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  prepareListingDraft: capability({
    name: "prepareListingDraft",
    toolName: "prepareListingDraft",
    purpose: "Collect listing fields into the existing draft flow; the model never publishes.",
    inputSchema: z
      .object({
        title: z.string().trim().min(1).max(120),
        description: z.string().trim().max(2_000).optional(),
        category: z.string().trim().max(80).optional(),
        price: z.number().nonnegative().optional(),
        quantity: z.number().int().min(1).max(999_999).optional(),
      })
      .strict(),
    outputSchema: z.object({
      draft: z.record(z.string(), z.unknown()).optional(),
      draftStep: z.string().optional(),
      preparedDraft: z.object({ draftId: uuid.optional() }),
    }),
    actors: ["SELLER", "SELLER_EMPLOYEE"],
    permissions: ["business.catalog.draft", "business.catalog.draft.price"],
    mutation: "PREPARE_ONLY",
    confirmation: "USER_CONFIRMATION",
    idempotency: "IDEMPOTENCY_KEY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "PENDING_ACTION_METADATA",
    canonicalService: "ai/listing-draft.listingDraft",
    availability: "MODEL_TOOL",
    modelActors: ["SELLER"],
  }),

  requestPublicationReview: capability({
    name: "requestPublicationReview",
    toolName: "requestPublicationReview",
    purpose: "Open the owner's existing publication review for a complete draft; the owner confirms.",
    inputSchema: z.object({ draftId: z.string().trim().min(1).max(200) }).strict(),
    outputSchema: z.object({
      preparedAction: z.object({ actionId: uuid, action: z.literal("PUBLISH_LISTING"), targetResource: z.string() }),
      resultSetId: uuid,
    }),
    actors: ["SELLER", "SELLER_EMPLOYEE"],
    permissions: ["business.catalog.draft"],
    mutation: "PREPARE_ONLY",
    confirmation: "USER_CONFIRMATION",
    idempotency: "IDEMPOTENCY_KEY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "PENDING_ACTION_METADATA",
    canonicalService: "ai/draft-actions.executeDraftActionTurn (publication review)",
    availability: "MODEL_TOOL",
    modelActors: ["SELLER"],
  }),

  readNegotiationStatus: capability({
    name: "readNegotiationStatus",
    toolName: "readNegotiationStatus",
    purpose: "Read the current negotiation state for a party to it.",
    inputSchema: z.object({ negotiationId: z.string().trim().min(1).max(200) }).strict(),
    outputSchema: z.object({
      negotiation: z.object({
        negotiationId: uuid,
        listingId: z.string(),
        title,
        role: z.enum(["BUYER", "SELLER"]),
        status: z.string(),
        quantity: z.number().int(),
        offerAmount: z.string().nullable(),
        counterAmount: z.string().nullable(),
        currency: z.string(),
      }),
    }),
    actors: ["BUYER", "SELLER", "SELLER_EMPLOYEE"],
    permissions: ["negotiation.party"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "lib/negotiations.negotiationForParty",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  prepareNegotiationProposal: capability({
    name: "prepareNegotiationProposal",
    toolName: "prepareNegotiationProposal",
    purpose: "Prepare one buyer offer or seller counter as a pending review; the user sends it.",
    inputSchema: z
      .object({
        negotiationId: z.string().trim().min(1).max(200).optional(),
        listingId: z.string().trim().min(1).max(200).optional(),
        amount: z.number().positive(),
        quantity: z.number().int().min(1).max(999).optional(),
      })
      .strict(),
    outputSchema: z.object({
      preparedAction: z.object({
        actionId: uuid,
        action: z.enum(["SEND_NEGOTIATION_OFFER", "COUNTER_NEGOTIATION"]),
        targetResource: z.string(),
      }),
      resultSetId: uuid,
    }),
    actors: ["BUYER", "SELLER"],
    permissions: ["negotiation.party"],
    mutation: "PREPARE_ONLY",
    confirmation: "USER_CONFIRMATION",
    idempotency: "IDEMPOTENCY_KEY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "PENDING_ACTION_METADATA",
    canonicalService: "ai/action-foundation.SEND_NEGOTIATION_OFFER/COUNTER_NEGOTIATION",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  readBuyerCart: capability({
    name: "readBuyerCart",
    toolName: "readCart",
    purpose: "Read the authenticated buyer's current cart.",
    inputSchema: empty,
    outputSchema: z.object({
      cart: z.array(z.object({
        listingId: z.string(),
        title,
        quantity: count,
        unitPrice: z.string().nullable(),
        availableQuantity: z.number().int().nullable(),
      })),
    }),
    actors: ["BUYER"],
    permissions: ["cart.owner"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "lib/marketplace-cart.getMarketplaceCart",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER"],
  }),

  prepareCartMutation: capability({
    name: "prepareCartMutation",
    toolName: "prepareCartChange",
    purpose: "Propose one cart line for the buyer's review; the cart changes only after confirmation.",
    inputSchema: z.object({ listingId: z.string().trim().min(1).max(200), quantity: z.number().int().min(1).max(999).optional() }).strict(),
    outputSchema: z.object({
      preparedAction: z.object({ actionId: uuid, action: z.literal("ADD_TO_CART"), targetResource: z.string() }),
      resultSetId: uuid,
    }),
    actors: ["BUYER"],
    permissions: ["marketplace.cart.write", "results.owner"],
    mutation: "MUTATING",
    confirmation: "USER_CONFIRMATION",
    idempotency: "IDEMPOTENCY_KEY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "ACTION_RECEIPT",
    canonicalService: "ai/action-foundation.ADD_TO_CART + lib/marketplace-cart.addMarketplaceCartItemOnce",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER"],
  }),

  reviewCheckout: capability({
    name: "reviewCheckout",
    toolName: "reviewCheckout",
    purpose: "Read the cart exactly as checkout sees it; no payment and no order occur.",
    inputSchema: empty,
    outputSchema: z.object({
      checkout: z.object({
        lines: z.number().int(),
        total: z.string(),
        currency: z.string(),
        readOnly: z.literal(true),
      }),
    }),
    actors: ["BUYER"],
    permissions: ["cart.owner"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "lib/commerce.planCheckout + lib/marketplace-cart.getMarketplaceCart",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER"],
  }),

  readAuthorizedOrders: capability({
    name: "readAuthorizedOrders",
    toolName: "readOrders",
    purpose: "Read orders the actor is a party to, in the active market.",
    inputSchema: z.object({ limit: z.number().int().min(1).max(20).default(10) }).strict(),
    outputSchema: z.object({ orders: z.array(z.object({ orderId: z.string(), status: z.string() })) }),
    actors: ["BUYER", "SELLER", "SELLER_EMPLOYEE"],
    permissions: ["order.party", "business.orders.read"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "ai/order-context.orderContext / orders by buyerId or sellerId",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  readFulfillmentStatus: capability({
    name: "readFulfillmentStatus",
    toolName: "readFulfillment",
    purpose: "Read fulfilment/delivery status for an order the actor may see; never changes it.",
    inputSchema: z.object({ orderId: z.string().trim().min(1).max(200) }).strict(),
    outputSchema: z.object({
      fulfillment: z.record(z.string(), z.unknown()),
    }),
    actors: ["BUYER", "SELLER", "SELLER_EMPLOYEE"],
    permissions: ["fulfilment.party", "business.orders.read"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "lib/delivery.getDeliveryView (participant-only)",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  searchExternalDomains: capability({
    name: "searchExternalDomains",
    toolName: "searchDomains",
    purpose: "Check domain availability and registration offers with Jassim Connect providers (external referral; never registers or pays).",
    inputSchema: z.object({ domain: z.string().optional(), name: z.string().optional() }).strict(),
    outputSchema: z.object({ kind: z.literal("SURFACE"), surface: z.literal("CONNECT_RESULTS") }).passthrough(),
    actors: ["BUYER", "SELLER"],
    permissions: ["marketplace.read", "market.legal.browsing"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "connect/conversation.connectDomainSearchTurn",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  searchConnectPartners: capability({
    name: "searchConnectPartners",
    toolName: "searchPartnerOffers",
    purpose: "Search reviewed Jassim Connect partner catalogs for external products and services (referral only; no internal order).",
    inputSchema: z.object({ query: z.string() }).strict(),
    outputSchema: z.object({ kind: z.literal("SURFACE"), surface: z.literal("CONNECT_RESULTS") }).passthrough(),
    actors: ["BUYER", "SELLER"],
    permissions: ["marketplace.read", "connect.partner.reviewed"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "connect/conversation.connectPartnerSearchTurn",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  searchBusinesses: capability({
    name: "searchBusinesses",
    toolName: "searchBusinesses",
    purpose: "Find published, verified DINAR businesses (clinics, restaurants, stores, providers) as entity cards; a phone only when its owner published it.",
    inputSchema: z.object({ query: z.string(), kind: z.string().optional() }).strict(),
    outputSchema: z.object({ kind: z.literal("SURFACE"), surface: z.literal("BUSINESS_DIRECTORY") }).passthrough(),
    actors: ["BUYER", "SELLER"],
    permissions: ["marketplace.read"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "ai/business-directory-turn.businessDirectoryTurn",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  describeCapabilities: capability({
    name: "describeCapabilities",
    toolName: "describeDinarCapabilities",
    purpose: "Describe what DINAR can and cannot do for this actor, from server-authored data, so no capability is invented.",
    inputSchema: empty,
    outputSchema: z.object({ kind: z.literal("SURFACE"), surface: z.literal("CAPABILITIES") }).passthrough(),
    actors: ["BUYER", "SELLER"],
    permissions: ["marketplace.read"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "ai/dinar-capabilities.dinarCapabilityCatalog",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  readOwnBusinessOverview: capability({
    name: "readOwnBusinessOverview",
    toolName: "readBusinessOverview",
    purpose: "Read the owner's own businesses: status, verification, catalog counts, completed sales (within granted business permissions).",
    inputSchema: empty,
    outputSchema: z.object({ kind: z.literal("SURFACE") }).passthrough(),
    actors: ["SELLER"],
    permissions: ["marketplace.read", "business.owner", "business.catalog.read", "business.analytics.read"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "lib/business-catalog.businessAnalytics",
    availability: "MODEL_TOOL",
    modelActors: ["SELLER"],
  }),

  readOwnOrderIssues: capability({
    name: "readOwnOrderIssues",
    toolName: "readOrderIssues",
    purpose: "Read disputes, refund obligations and cash refund cases on the actor's own orders (read only).",
    inputSchema: empty,
    outputSchema: z.object({ kind: z.literal("SURFACE") }).passthrough(),
    actors: ["BUYER", "SELLER"],
    permissions: ["marketplace.read", "orders.party"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "ai/model-read-capabilities.readOrderIssues",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  prepareBusinessListingChange: capability({
    name: "prepareBusinessListingChange",
    toolName: "prepareBusinessListingAction",
    purpose: "Prepare a price, pause, resume or stock-out change to the owner's own business product as a review; executed only after the owner confirms.",
    inputSchema: z.object({ action: z.string(), product: z.string(), newPrice: z.string().optional() }).strict(),
    outputSchema: z.object({ kind: z.literal("SURFACE"), surface: z.literal("BUSINESS_LISTING_REVIEW") }).passthrough(),
    actors: ["SELLER"],
    permissions: ["business.owner", "business.listing.update", "business.inventory.manage"],
    mutation: "PREPARE_ONLY",
    confirmation: "USER_CONFIRMATION",
    idempotency: "IDEMPOTENCY_KEY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "PENDING_ACTION_METADATA",
    canonicalService: "ai/business-turn.executeBusinessTurn",
    availability: "MODEL_TOOL",
    modelActors: ["SELLER"],
  }),

  readOwnSellerDues: capability({
    name: "readOwnSellerDues",
    toolName: "readSellerDues",
    purpose: "Read the seller's own commission dues from the order policy snapshot, net of recorded reversals (read only).",
    inputSchema: empty,
    outputSchema: z.object({ kind: z.literal("SURFACE"), surface: z.literal("DUES") }).passthrough(),
    actors: ["SELLER"],
    permissions: ["marketplace.read", "seller.dues.owner"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "lib/seller-dues.sellerDuesView",
    availability: "MODEL_TOOL",
    modelActors: ["SELLER"],
  }),

  readOwnAiUsage: capability({
    name: "readOwnAiUsage",
    toolName: "readAiUsage",
    purpose: "Read the user's own JassimAI allowance (recorded use, limits, renewal, provisional flag) with an optional server-computed projection.",
    inputSchema: z.object({ question: z.string().optional(), horizonDays: z.number().optional() }).strict(),
    outputSchema: z.object({ kind: z.literal("SURFACE"), surface: z.literal("AI_USAGE") }).passthrough(),
    actors: ["BUYER", "SELLER"],
    permissions: ["marketplace.read", "ai.usage.owner"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "ai/usage-turn.usageCardView",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  readOwnAccountStatus: capability({
    name: "readOwnAccountStatus",
    toolName: "readMyAccountStatus",
    purpose: "Read the user's own account status from server records: signed in or guest, phone verification, account state, role, market, subscription status and billing mode, AI allowance. Never a phone number, credential or payment detail.",
    inputSchema: z.object({}).strict(),
    outputSchema: z.object({ kind: z.literal("SURFACE"), surface: z.literal("ACCOUNT_STATUS") }).passthrough(),
    actors: ["BUYER", "SELLER"],
    permissions: ["marketplace.read", "ai.usage.owner"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "ai/model-read-capabilities.readMyAccountStatus",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  readOwnConnectPartnership: capability({
    name: "readOwnConnectPartnership",
    toolName: "readConnectPartnerStatus",
    purpose: "Read the user's own Jassim Connect partnerships and agreement status/terms, through Connect's own access checks (read only).",
    inputSchema: empty,
    outputSchema: z.object({ kind: z.literal("SURFACE"), surface: z.literal("CONNECT_RESULTS") }).passthrough(),
    actors: ["BUYER", "SELLER"],
    permissions: ["marketplace.read", "connect.partner.member", "connect.reports.read"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "connect/partners.listConnectPartners",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  findOwnConnectTools: capability({
    name: "findOwnConnectTools",
    toolName: "findConnectTools",
    purpose: "Rank tools of verified Jassim Connect stores for a need: the actor's own and those opened to customers (read only; names and capabilities only).",
    inputSchema: z.object({ need: z.string() }).strict(),
    outputSchema: z.object({ kind: z.literal("SURFACE"), surface: z.literal("CONNECT_TOOLS") }).passthrough(),
    actors: ["BUYER", "SELLER"],
    permissions: ["marketplace.read", "connect.partner.member"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "connect/tool-router.findConnectTools",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  useOwnConnectTool: capability({
    name: "useOwnConnectTool",
    toolName: "useConnectTool",
    purpose: "Use one routed Connect tool: a read returns untrusted provider data; a write only becomes the person's confirmation card (never executed here).",
    inputSchema: z.object({ toolId: z.string(), arguments: z.record(z.string(), z.unknown()).optional() }).strict(),
    outputSchema: z.object({ kind: z.literal("SURFACE"), surface: z.literal("CONNECT_TOOL_RESULT") }).passthrough(),
    actors: ["BUYER", "SELLER"],
    permissions: ["marketplace.read", "connect.partner.member"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "connect/tool-router.useConnectTool",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  proposeConnectWorkflow: capability({
    name: "proposeConnectWorkflow",
    toolName: "proposeConnectWorkflow",
    purpose: "Propose an ordered multi-store plan of tools the person may use; stored pending and executed only by the person's single confirmation (never here).",
    inputSchema: z.object({ steps: z.array(z.object({ toolId: z.string(), arguments: z.record(z.string(), z.unknown()).optional() }).strict()) }).strict(),
    outputSchema: z.object({ kind: z.literal("SURFACE"), surface: z.literal("CONNECT_WORKFLOW") }).passthrough(),
    actors: ["BUYER", "SELLER"],
    permissions: ["marketplace.read", "connect.partner.member"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "connect/workflows.proposeConnectWorkflow",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  readPublishedPolicy: capability({
    name: "readPublishedPolicy",
    toolName: "readPolicy",
    purpose: "Read DINAR's currently published policy summaries and sections (read only; not legal advice).",
    inputSchema: z.object({ key: z.string().optional() }).strict(),
    outputSchema: z.object({ kind: z.literal("SURFACE"), surface: z.literal("POLICIES") }).passthrough(),
    actors: ["BUYER", "SELLER"],
    permissions: ["marketplace.read"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "lib/policies.currentPolicies",
    availability: "MODEL_TOOL",
    modelActors: ["BUYER", "SELLER"],
  }),

  readOwnInventoryAnalysis: capability({
    name: "readOwnInventoryAnalysis",
    toolName: "readInventoryAnalysis",
    purpose: "Read and analyze the seller's own inventory stock health, low-stock and out-of-stock offers, and missing prices (read only).",
    inputSchema: z.object({ lowStockThreshold: z.number().int().min(1).max(1000).optional() }).strict(),
    outputSchema: z.object({ kind: z.literal("SURFACE"), surface: z.literal("INVENTORY_ANALYSIS") }).passthrough(),
    actors: ["SELLER"],
    permissions: ["marketplace.read", "business.owner", "business.inventory.read"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "ai/model-read-capabilities.readInventoryAnalysis",
    availability: "MODEL_TOOL",
    modelActors: ["SELLER"],
  }),

  readProactiveBusinessInsights: capability({
    name: "readProactiveBusinessInsights",
    toolName: "readProactiveBusinessInsights",
    purpose: "Read evidence-backed proactive business opportunities from the seller's own search appearances, cart demand, stock levels, and orders (read only; no fabricated metrics).",
    inputSchema: z.object({ windowDays: z.number().int().min(1).max(90).optional() }).strict(),
    outputSchema: z.object({ kind: z.literal("SURFACE"), surface: z.literal("PROACTIVE_BUSINESS_INSIGHTS") }).passthrough(),
    actors: ["SELLER"],
    permissions: ["marketplace.read", "business.owner", "business.analytics.read"],
    mutation: "READ_ONLY",
    confirmation: "NONE",
    idempotency: "READ_ONLY",
    timeoutMs: MODEL_TOOL_TIMEOUT_MS,
    audit: "REDACTED_TURN_METADATA",
    canonicalService: "ai/model-read-capabilities.readProactiveBusinessInsights",
    availability: "MODEL_TOOL",
    modelActors: ["SELLER"],
  }),
};

export const MODEL_TOOL_CAPABILITIES = CAPABILITY_NAMES.filter(
  (name) => CAPABILITY_REGISTRY[name].availability === "MODEL_TOOL",
);

export function capabilityForTool(toolName: string): CapabilityDefinition | undefined {
  return Object.values(CAPABILITY_REGISTRY).find((definition) => definition.toolName === toolName);
}

/** The model's tool list is derived from this registry, never invented by a provider adapter. */
export function modelToolCapabilityDefinitions(): CapabilityDefinition[] {
  return MODEL_TOOL_CAPABILITIES.map((name) => CAPABILITY_REGISTRY[name]);
}

/** No live provider call was made while building AI-FOUNDATION-01; scripted gateways only. */
export const LIVE_PROVIDER_STATUS = "LIVE_PROVIDER_NOT_VERIFIED" as const;
