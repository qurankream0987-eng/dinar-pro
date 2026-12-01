/**
 * Capability lifecycle.
 *
 * The state is *derived* from facts the server already holds — connection status, grant, persisted
 * verification, OAuth expiry and the capability's own metadata. Nothing can set `AVAILABLE` by
 * asserting it: the inputs are the owner's grant, a real successful test, and a live connection.
 *
 *   DISCOVERED ─▶ UNVERIFIED ─▶ VERIFIED ─▶ AVAILABLE
 *        │             │            │            │
 *        └─ BLOCKED (no grant) ─────┘            ├─ DEGRADED (description changed / last test failed)
 *                                                ├─ EXPIRED (credential or authorization expired)
 *                                                ├─ REVOKED (connection revoked)
 *                                                └─ UNSUPPORTED (no usable transport/session)
 */
import type { Capability, CapabilityState } from "../core/types";

export interface CapabilityStateInput {
  capability: Capability;
  /** The owner's grant row, or null when none exists (deny-by-default). */
  grant?: "GRANTED" | "DENIED" | null;
  connectionStatus?: "ACTIVE" | "REVOKED";
  /** True when the connection's OAuth grant is past its expiry and cannot be refreshed. */
  credentialExpired?: boolean;
  /** True when the transport exists but this process cannot execute it (e.g. WebMCP off). */
  unsupportedReason?: string;
  /** Injected clock for deterministic tests. */
  now?: number;
}

export interface CapabilityStateResult {
  state: CapabilityState;
  reason: string;
}

const HOUR = 3_600_000;
/** A successful PROBE is evidence for a day; after that the capability is DEGRADED, not AVAILABLE. */
export const VERIFICATION_TTL_MS = 24 * HOUR;

export function capabilityState(input: CapabilityStateInput): CapabilityStateResult {
  const { capability } = input;
  const now = input.now ?? Date.now();
  if (input.unsupportedReason) return { state: "UNSUPPORTED", reason: input.unsupportedReason };
  if (capability.state === "UNSUPPORTED") {
    return { state: "UNSUPPORTED", reason: capability.stateReason ?? "لا يوجد نقل قابل للتنفيذ لهذه القدرة" };
  }
  if (input.connectionStatus === "REVOKED") return { state: "REVOKED", reason: "أُلغي الاتصال من المالك" };
  if (input.credentialExpired) return { state: "EXPIRED", reason: "انتهت صلاحية تفويض المزوّد" };

  const verifiedAt = capability.lastSuccessfulTest ? Date.parse(capability.lastSuccessfulTest) : NaN;
  const verified = capability.verification === "VERIFIED" && Number.isFinite(verifiedAt);
  const fresh = verified && now - verifiedAt <= VERIFICATION_TTL_MS;

  if (input.grant !== "GRANTED") return { state: "BLOCKED", reason: "لم يمنح مالك الموقع هذه الصلاحية" };
  // A changed provider description outranks an older successful test: the contract moved.
  if (capability.verification === "STALE") {
    return { state: "DEGRADED", reason: "تغيّر وصف العملية لدى المزوّد؛ يلزم إعادة الفحص" };
  }
  if (capability.verification === "UNVERIFIED") {
    return { state: "DEGRADED", reason: "فشل آخر اختبار للقدرة؛ أعد التحقق" };
  }
  if (verified && !fresh) return { state: "DEGRADED", reason: "آخر اختبار ناجح أقدم من 24 ساعة؛ أعد التحقق" };
  if (verified) return { state: "AVAILABLE", reason: "ممنوحة ومتحقق منها" };
  // Granted and never tested: the owner authorized it, the runtime still asks the person for a
  // write/execute call, and a READ may run while the first successful test is recorded.
  if (capability.verification === "DISCOVERED" || capability.verification === "AUTHORIZED") {
    return { state: "AUTHORIZED", reason: "ممنوحة، ولم تُختبر بعد" };
  }
  return { state: "UNVERIFIED", reason: "لم تُتحقق بعد" };
}

/** States the runtime may execute. Everything else is refused with the derived reason. */
export function isExecutableState(state: CapabilityState): boolean {
  return state === "AVAILABLE" || state === "VERIFIED" || state === "AUTHORIZED" || state === "DEGRADED";
}

/**
 * Execution policy is stricter than visibility: an inference or a degraded test may be *shown* to
 * the model, but a write/execute call from a DEGRADED capability is refused until re-verified.
 */
export function assertExecutionAllowed(state: CapabilityState, access: Capability["access"]): string | null {
  // AUTHORIZED = the owner granted it; the person's approval still gates write/execute calls.
  if (state === "AVAILABLE" || state === "AUTHORIZED" || state === "VERIFIED") return null;
  // A degraded test may still answer reads, but must never carry a side effect.
  if (state === "DEGRADED" && access === "READ") return null;
  return `حالة القدرة ${state} لا تسمح بهذه العملية (${access})`;
}
