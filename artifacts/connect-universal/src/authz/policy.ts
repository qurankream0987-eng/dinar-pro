/**
 * Three separate decisions, never collapsed into one:
 *
 *   1. the site owner's grant      — may Jassim call this capability at all?
 *   2. Jassim's technical ability  — is a credential present, valid and unrevoked?
 *   3. the end user's approval     — may *this* operation, with *these* arguments, happen now?
 *
 * An owner granting `orders.create` does not authorize a shopper's order: the shopper (or the
 * person the assistant is acting for) still approves the exact arguments once.
 */
import type { Capability, RiskLevel } from "../core/types";

export interface ConsentRequirement {
  required: boolean;
  reasons: string[];
}

const RISK_ORDER: RiskLevel[] = ["LOW", "MEDIUM", "HIGH", "CRITICAL"];

export function requiresUserConsent(capability: Capability): ConsentRequirement {
  const reasons: string[] = [];
  if (capability.access === "WRITE") reasons.push("العملية تُغيّر بيانات لدى الجهة");
  if (capability.access === "EXECUTE") reasons.push("العملية تُنفّذ إجراءً أو التزامًا");
  if (RISK_ORDER.indexOf(capability.risk) >= RISK_ORDER.indexOf("HIGH")) {
    reasons.push(`مستوى المخاطر ${capability.risk}`);
  }
  // An unknown price is not a free price: ask before a call that may cost the user money.
  // Reading a public catalog is not such a call, even when its price list is unknown.
  if (capability.access !== "READ" && capability.cost.kind !== "FREE") {
    reasons.push("تكلفة الاستدعاء غير مؤكدة");
  }
  return { required: reasons.length > 0, reasons };
}

/** Human-readable one-liner shown on the approval card. */
export function describeCapabilityForApproval(capability: Capability, connectionName: string): string {
  const verb =
    capability.access === "READ" ? "قراءة" : capability.access === "WRITE" ? "تعديل" : "تنفيذ";
  return `${verb} عبر ${connectionName}: ${capability.key}`;
}
