/**
 * Centralized, configurable entitlement boundary for paid-plan card capabilities.
 *
 * Rules (Section 7):
 * - No hardcoded subscription prices.
 * - No invented subscription tiers.
 * - Never blocks ordinary product search or basic buying/selling.
 * - Keeps offer creation / offer management configurable until Free / Go / Pro / Business
 *   entitlements are finalized by the product owner and server policy.
 */

export type CardCapabilityKey =
  | "ORDINARY_SEARCH"
  | "BASIC_LISTING_DRAFT"
  | "OFFER_VIEW"
  | "OFFER_CREATE"
  | "OFFER_MANAGE"
  | "WHOLESALE_OFFER_CREATE";

export type EntitlementDecisionStatus =
  | "ALLOWED"
  | "PLAN_REQUIRED"
  | "UNCONFIGURED_PENDING_DECISION"
  | "DISABLED";

export interface EntitlementDecision {
  capability: CardCapabilityKey;
  status: EntitlementDecisionStatus;
  allowed: boolean;
  /** True when the decision comes from explicit server-supplied entitlements. */
  serverConfigured: boolean;
  reasonAr?: string;
  reasonEn?: string;
}

export interface CardEntitlementPolicyInput {
  /** Server-granted capability keys (e.g. from subscription overview / user entitlements). */
  grantedCapabilities?: readonly string[];
  /** Explicit server policy map when configured by the backend. */
  policyOverrides?: Partial<Record<CardCapabilityKey, EntitlementDecisionStatus>>;
}

const ALWAYS_OPEN_CAPABILITIES: ReadonlySet<CardCapabilityKey> = new Set([
  "ORDINARY_SEARCH",
  "BASIC_LISTING_DRAFT",
]);

const PAID_PLAN_BOUNDARY_CAPABILITIES: ReadonlySet<CardCapabilityKey> = new Set([
  "OFFER_CREATE",
  "OFFER_MANAGE",
  "WHOLESALE_OFFER_CREATE",
]);

export function resolveCardCapabilityEntitlement(
  capability: CardCapabilityKey,
  policy?: CardEntitlementPolicyInput,
): EntitlementDecision {
  if (ALWAYS_OPEN_CAPABILITIES.has(capability)) {
    return {
      capability,
      status: "ALLOWED",
      allowed: true,
      serverConfigured: true,
    };
  }

  const override = policy?.policyOverrides?.[capability];
  if (override) {
    return {
      capability,
      status: override,
      allowed: override === "ALLOWED",
      serverConfigured: true,
      ...(override === "PLAN_REQUIRED"
        ? {
            reasonAr: "إنشاء وإدارة العروض يتطلب تفعيل باقة مؤهلة وفق سياسة الاشتراك المعتمدة.",
            reasonEn: "Creating and managing offers requires an eligible plan under the active entitlement policy.",
          }
        : override === "DISABLED"
          ? {
              reasonAr: "هذه الميزة غير مفعّلة حاليًا في هذا السوق.",
              reasonEn: "This capability is currently disabled in this market.",
            }
          : {}),
    };
  }

  if (policy?.grantedCapabilities) {
    const granted = policy.grantedCapabilities.includes(capability);
    return {
      capability,
      status: granted ? "ALLOWED" : "PLAN_REQUIRED",
      allowed: granted,
      serverConfigured: true,
      ...(!granted
        ? {
            reasonAr: "هذه القدرة غير مشمولة في صلاحيات حسابك الحالية.",
            reasonEn: "This capability is not included in your current account entitlements.",
          }
        : {}),
    };
  }

  if (capability === "OFFER_VIEW") {
    return {
      capability,
      status: "ALLOWED",
      allowed: true,
      serverConfigured: false,
    };
  }

  if (PAID_PLAN_BOUNDARY_CAPABILITIES.has(capability)) {
    return {
      capability,
      status: "UNCONFIGURED_PENDING_DECISION",
      allowed: false,
      serverConfigured: false,
      reasonAr: "صلاحية نشر وإدارة العروض بانتظار اعتماد قواعد الباقات من الخادم؛ يمكنك تجهيز المسودة والمعاينة فقط.",
      reasonEn: "Offer publication entitlements are awaiting server plan policy; draft and preview remain available.",
    };
  }

  return {
    capability,
    status: "DISABLED",
    allowed: false,
    serverConfigured: false,
  };
}
