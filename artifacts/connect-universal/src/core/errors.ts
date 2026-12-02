/**
 * Every failure in Jassim Connect is a typed, client-safe error.
 * Messages never carry provider bodies or secret material: only a stable code and a short,
 * human-readable reason. Details live in the audit log, already redacted.
 */
export type ConnectErrorCode =
  | "UNAUTHORIZED"
  | "INVALID_REQUEST"
  | "INVALID_URL"
  | "UNSAFE_URL"
  | "BLOCKED_PRIVATE_ADDRESS"
  | "BLOCKED_METADATA_ADDRESS"
  | "BLOCKED_PROTOCOL"
  | "BLOCKED_PORT"
  | "REDIRECT_BLOCKED"
  | "TOO_MANY_REDIRECTS"
  | "RESPONSE_TOO_LARGE"
  | "UNSUPPORTED_CONTENT_TYPE"
  | "UPSTREAM_TIMEOUT"
  | "UPSTREAM_UNAVAILABLE"
  | "CANCELLED"
  | "UNSUPPORTED_PROTOCOL"
  | "BROWSER_OBSTACLE"
  | "AUTH_EXPIRED"
  | "DISCOVERY_FAILED"
  | "NO_TECHNICAL_INTERFACE"
  | "SPEC_INVALID"
  | "SPEC_TOO_COMPLEX"
  | "MCP_HANDSHAKE_FAILED"
  | "MCP_TOOL_INVALID"
  | "OAUTH_NOT_SUPPORTED"
  | "OAUTH_STATE_INVALID"
  | "OAUTH_EXCHANGE_FAILED"
  | "NOT_FOUND"
  | "POLICY_BLOCKED"
  | "PAYMENT_DISABLED"
  | "NOT_IMPLEMENTED"
  | "UNVERIFIED_RESULT"
  | "APPROVAL_REQUIRED"
  | "CAPABILITY_NOT_FOUND"
  | "CAPABILITY_NOT_GRANTED"
  | "CAPABILITY_STALE"
  | "CAPABILITY_UNVERIFIED"
  | "CONSENT_REQUIRED"
  | "CONSENT_INVALID"
  | "CONNECTION_NOT_FOUND"
  | "CONNECTION_REVOKED"
  | "CROSS_TENANT_DENIED"
  | "IDEMPOTENCY_CONFLICT"
  | "RATE_LIMITED"
  | "VERIFICATION_FAILED"
  | "PROVIDER_ERROR"
  | "PROVIDER_REFUSED"
  | "VAULT_UNAVAILABLE"
  | "INTERNAL";

const STATUS: Record<ConnectErrorCode, number> = {
  UNAUTHORIZED: 401,
  INVALID_REQUEST: 400,
  INVALID_URL: 400,
  UNSAFE_URL: 400,
  BLOCKED_PRIVATE_ADDRESS: 400,
  BLOCKED_METADATA_ADDRESS: 400,
  BLOCKED_PROTOCOL: 400,
  BLOCKED_PORT: 400,
  REDIRECT_BLOCKED: 400,
  TOO_MANY_REDIRECTS: 400,
  RESPONSE_TOO_LARGE: 502,
  UNSUPPORTED_CONTENT_TYPE: 502,
  UPSTREAM_TIMEOUT: 504,
  UPSTREAM_UNAVAILABLE: 502,
  CANCELLED: 499,
  UNSUPPORTED_PROTOCOL: 422,
  BROWSER_OBSTACLE: 409,
  AUTH_EXPIRED: 401,
  DISCOVERY_FAILED: 502,
  NO_TECHNICAL_INTERFACE: 422,
  SPEC_INVALID: 422,
  SPEC_TOO_COMPLEX: 422,
  MCP_HANDSHAKE_FAILED: 502,
  MCP_TOOL_INVALID: 502,
  OAUTH_NOT_SUPPORTED: 422,
  OAUTH_STATE_INVALID: 409,
  OAUTH_EXCHANGE_FAILED: 502,
  NOT_FOUND: 404,
  POLICY_BLOCKED: 403,
  PAYMENT_DISABLED: 403,
  NOT_IMPLEMENTED: 501,
  UNVERIFIED_RESULT: 502,
  APPROVAL_REQUIRED: 409,
  CAPABILITY_NOT_FOUND: 404,
  CAPABILITY_NOT_GRANTED: 403,
  CAPABILITY_STALE: 409,
  CAPABILITY_UNVERIFIED: 409,
  CONSENT_REQUIRED: 409,
  CONSENT_INVALID: 409,
  CONNECTION_NOT_FOUND: 404,
  CONNECTION_REVOKED: 409,
  CROSS_TENANT_DENIED: 404,
  IDEMPOTENCY_CONFLICT: 409,
  RATE_LIMITED: 429,
  VERIFICATION_FAILED: 502,
  PROVIDER_ERROR: 502,
  PROVIDER_REFUSED: 502,
  VAULT_UNAVAILABLE: 503,
  INTERNAL: 500,
};

export class ConnectError extends Error {
  readonly code: ConnectErrorCode;
  readonly status: number;
  readonly details?: Record<string, unknown>;

  constructor(code: ConnectErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "ConnectError";
    this.code = code;
    this.status = STATUS[code] ?? 500;
    if (details) this.details = details;
  }

  toJSON() {
    return { error: { code: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) } };
  }
}

export function isConnectError(value: unknown): value is ConnectError {
  return value instanceof ConnectError;
}

/** Client-safe shape for anything thrown inside a request handler. */
export function toPublicError(error: unknown): { status: number; body: unknown } {
  if (isConnectError(error)) return { status: error.status, body: error.toJSON() };
  return {
    status: 500,
    body: { error: { code: "INTERNAL", message: "حدث خطأ غير متوقع داخل Connect" } },
  };
}
