/** Read / Write / Execute is decided by the HTTP method (or MCP annotation), never by a label. */
export type AccessClass = "READ" | "WRITE" | "EXECUTE";

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";

export type Protocol = "OPENAPI" | "MCP" | "OAUTH2" | "REST" | "WEBSITE";

/** Where a fact came from. `OBSERVED` means we fetched it; `INFERRED` means we guessed. Never mixed. */
export type EvidenceKind = "OBSERVED" | "INFERRED";

export interface Evidence {
  kind: EvidenceKind;
  source: string;
  fetchedAt: string;
  digest: string;
  note?: string;
}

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
  protocol: "OPENAPI" | "MCP";
  /** OPENAPI: method + path template. MCP: tool name. */
  key: string;
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path?: string;
  /** Argument names that travel in the JSON request body (flattened for the model). */
  bodyParams?: string[];
  toolName?: string;
  /** MCP endpoint that serves the tool (same origin as the connection endpoint). */
  endpoint?: string;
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

export interface DiscoveryReport {
  input: string;
  site: SiteProfile;
  protocols: {
    openapi: { documents: { url: string; version: string; operations: number }[] };
    mcp: { endpoints: { url: string; protocolVersion: string; tools: number }[] };
    oauth: {
      authorizationServer: string | null;
      resource: string | null;
      scopes: string[];
    };
  };
  capabilities: Omit<Capability, "id" | "connectionId" | "siteId" | "createdAt" | "updatedAt">[];
  limits: {
    /** What Connect could not determine, stated instead of invented. */
    unknown: string[];
    refused: { what: string; reason: string }[];
  };
  trust: { observed: number; inferred: number };
  durationMs: number;
}
