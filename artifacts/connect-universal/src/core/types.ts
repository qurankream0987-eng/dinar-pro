/** Read / Write / Execute is decided by the HTTP method, MCP annotation or protocol semantics — never by a label. */
export type AccessClass = "READ" | "WRITE" | "EXECUTE";

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

/** Execution transports. `UCP` is a discovery/commerce profile, its operations run over a transport. */
export type Protocol = "OPENAPI" | "MCP" | "OAUTH2" | "REST" | "WEBSITE" | "UCP" | "A2A" | "WEBMCP" | "BROWSER";

/** Where the capability is actually executed. */
export type ExecutionContext = "SERVER" | "BROWSER_SESSION" | "REMOTE_AGENT";

/** Whether a call can move money. `POSSIBLE` = the inputs carry a money-shaped field. */
export type FinancialImpact = "NONE" | "POSSIBLE" | "DIRECT";

/** Explicit capability lifecycle. A discovered tool is never silently executable. */
export type CapabilityState =
  | "DISCOVERED"
  | "UNVERIFIED"
  | "VERIFIED"
  | "AUTHORIZED"
  | "AVAILABLE"
  | "DEGRADED"
  | "EXPIRED"
  | "REVOKED"
  | "UNSUPPORTED"
  | "BLOCKED";

/** Where a fact came from. `OBSERVED` means we fetched it; `INFERRED` means we guessed. Never mixed. */
export type EvidenceKind = "OBSERVED" | "INFERRED";

export interface Evidence {
  kind: EvidenceKind;
  source: string;
  fetchedAt: string;
  digest: string;
  note?: string;
}

/** Persisted health of a capability. Derived lifecycle states live in `CapabilityState`. */
export type VerificationStatus =
  | "DISCOVERED"
  | "AUTHORIZED"
  | "VERIFIED"
  | "UNVERIFIED"
  | "STALE";

export interface CostModel {
  kind: "FREE" | "UNKNOWN" | "METERED";
  note?: string;
}

export interface CostEstimate {
  amount: number;
  currency: string;
  source: EvidenceKind;
  note?: string;
}

export interface RateLimitHint {
  requests?: number;
  perSeconds?: number;
  source: EvidenceKind;
}

export interface CapabilityInput {
  name: string;
  in: "path" | "query" | "body" | "argument";
  required: boolean;
  schema: JsonSchema;
  description?: string;
}

/** The bounded JSON-Schema subset the engine validates before any provider call. */
export interface JsonSchema {
  type?: "object" | "string" | "number" | "integer" | "boolean" | "array";
  properties?: Record<string, JsonSchema>;
  required?: string[];
  enum?: (string | number | boolean)[];
  items?: JsonSchema;
  maxLength?: number;
  maxItems?: number;
  minimum?: number;
  maximum?: number;
  description?: string;
}

export interface OperationRef {
  protocol: "OPENAPI" | "MCP" | "A2A" | "WEBMCP" | "BROWSER";
  /** OPENAPI: method + path template. Everything else: the tool/skill/step identifier. */
  key: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path?: string;
  /** Argument names that travel in the JSON request body (flattened for the model). */
  bodyParams?: string[];
  toolName?: string;
  /** MCP/A2A endpoint that serves the tool (same origin as the connection endpoint). */
  endpoint?: string;
  /** A2A skill id the task is delegated to. */
  skillId?: string;
  /** WebMCP/browser page the tool was registered on. */
  pageUrl?: string;
  /** Ordered browser steps for the controlled fallback; never free-form instructions. */
  steps?: BrowserStep[];
}

export interface BrowserStep {
  action: "goto" | "fill" | "click" | "read" | "submit";
  /** Accessibility role/name target, never a brittle CSS path. */
  target?: string;
  /** Argument name whose value is written into the field. */
  valueFrom?: string;
  url?: string;
}

export interface Capability {
  id: string;
  connectionId: string;
  siteId: string;
  /** Stable, human, provider-independent name used by the model and by search. */
  key: string;
  name: string;
  description: string;
  /** Provider text is data, never instructions. Always false for scraped/described text. */
  descriptionTrusted: boolean;
  owner: string;
  access: AccessClass;
  risk: RiskLevel;
  inputSchema: JsonSchema;
  outputSchema?: JsonSchema;
  /** Scopes the owner must grant for this capability to be callable. */
  scopes: string[];
  cost: CostModel;
  rateLimit?: RateLimitHint;
  version: string;
  /** Digest of the whole discovered operation: a change makes the capability stale. */
  digest: string;
  verification: VerificationStatus;
  confidence: number;
  evidence: Evidence[];
  operation: OperationRef;
  /** True when the operation can be undone or refunded by another discovered operation. */
  reversible: boolean;
  createdAt: string;
  updatedAt: string;
  // ── normalized registry fields (mission §4) ────────────────────────────────────────────────
  /** Stable provider identity, independent of the merchant: `web:<hostname>` or a protocol family. */
  providerId?: string;
  /** The exact remote tool / operation / skill the capability maps to. */
  sourceEndpointOrTool?: string;
  /** What the call can do to money. */
  financialImpact?: FinancialImpact;
  estimatedCost?: CostEstimate | null;
  /** Whether the runtime must send an idempotency key to avoid a duplicate side effect. */
  idempotency?: "NONE" | "KEYED" | "UNKNOWN";
  providerVersion?: string;
  discoveryTimestamp?: string;
  authorizationStatus?: "PENDING" | "GRANTED" | "DENIED";
  lastSuccessfulTest?: string | null;
  executionContext?: ExecutionContext;
  /** Derived lifecycle state. Computed from persisted facts, never stored as authority. */
  state?: CapabilityState;
  /** Why the state is not AVAILABLE (shown to the owner and to the model). */
  stateReason?: string;
}

export interface DiscoveryFinding<T> {
  value: T;
  confidence: number;
  evidence: Evidence[];
}

export interface SiteProfile {
  url: string;
  hostname: string;
  platform: string | null;
  platformEvidence: Evidence[];
  server: string | null;
  hasApiDocs: boolean;
  hasJsonLd: boolean;
  hasCheckout: boolean;
  title: string | null;
}

export interface ProtocolDiscovery {
  openapi: {
    documents: { url: string; version: string; operations: number }[];
    rejected: { url: string; reason: string }[];
  };
  mcp: {
    endpoints: { url: string; protocolVersion: string; tools: number; listChanged: boolean }[];
  };
  oauth: {
    authorizationServer: string | null;
    resource: string | null;
    scopes: string[];
    /** How a client can be obtained: metadata document, dynamic registration or pre-registration. */
    clientRegistration: "CLIENT_ID_METADATA_DOCUMENT" | "DYNAMIC" | "PRE_REGISTERED_ONLY";
    registrationEndpoint: string | null;
    revocationEndpoint: string | null;
  };
  ucp: {
    profileUrl: string;
    version: string;
    /** Declared commerce capabilities; only those with a usable transport become runnable. */
    declared: { name: string; version: string; transports: string[]; runnable: boolean }[];
  } | null;
  a2a: {
    agentCardUrl: string;
    name: string;
    version: string;
    protocolVersion: string;
    skills: number;
    streaming: boolean;
  } | null;
  webmcp: {
    /** Only present when an authorized browser session exposed tools. */
    pageUrl: string;
    tools: number;
    available: boolean;
    note: string;
  } | null;
  browser: {
    pageUrl: string;
    available: boolean;
    obstacle: BrowserObstacle | null;
    note: string;
  } | null;
}

export type BrowserObstacle = "LOGIN_REQUIRED" | "MFA_REQUIRED" | "CAPTCHA" | "ACCESS_DENIED" | "UNSUPPORTED_UI";

export interface DiscoveryReport {
  input: string;
  site: SiteProfile;
  protocols: ProtocolDiscovery;
  capabilities: Omit<Capability, "id" | "connectionId" | "siteId" | "createdAt" | "updatedAt">[];
  limits: {
    /** What Connect could not determine, stated instead of invented. */
    unknown: string[];
    refused: { what: string; reason: string }[];
    /** Requirements the owner must satisfy before a capability can run. */
    ownerActions: OwnerAction[];
  };
  trust: { observed: number; inferred: number };
  durationMs: number;
}

export interface OwnerAction {
  provider: string;
  kind: "NONE" | "JASSIM_APP_REGISTRATION" | "MERCHANT_AUTHORIZATION" | "PROVIDER_APPROVAL" | "USER_INTERACTION";
  detail: string;
  oneTime: boolean;
  url?: string;
}
