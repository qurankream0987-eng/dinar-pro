/**
 * The canonical capability catalogue.
 *
 * A provider does not "have" a capability because it sells products. It has exactly the identifiers
 * its adapter manifest declares, with the scopes it actually maps. Anything else stays unavailable.
 */
import { ConnectError } from "../core/errors";
import {
  CANONICAL_CAPABILITIES,
  type CanonicalCapabilityId,
  type CapabilityDefinition,
  type CapabilityKind,
  type IdempotencyMode,
  type RiskLevel,
} from "./types";

const COMMERCE_SCOPES: Record<string, string[]> = {
  product: ["products:read", "products:write"],
  inventory: ["inventory:read", "inventory:write"],
  price: ["price:read", "price:write"],
  cart: ["cart:read", "cart:write"],
  checkout: ["checkout:read", "checkout:write"],
  order: ["orders:read", "orders:write"],
  shipment: ["shipments:read"],
  customer: ["customers:read"],
};

interface Seed {
  id: CanonicalCapabilityId;
  title: string;
  description: string;
  kind: CapabilityKind;
  risk: RiskLevel;
  scopes: string[];
  confirmation?: boolean;
  idempotency?: IdempotencyMode;
}

const COMMERCE: Seed[] = [
  { id: "product.search", title: "بحث المنتجات", description: "قراءة كتالوج التاجر والبحث فيه", kind: "READ", risk: "LOW", scopes: COMMERCE_SCOPES.product!.slice(0, 1) },
  { id: "product.read", title: "قراءة منتج", description: "قراءة منتج واحد بخياراته", kind: "READ", risk: "LOW", scopes: COMMERCE_SCOPES.product!.slice(0, 1) },
  { id: "product.create", title: "إنشاء منتج", description: "إضافة منتج إلى كتالوج التاجر", kind: "WRITE", risk: "MEDIUM", scopes: [COMMERCE_SCOPES.product![1]!], confirmation: true, idempotency: "KEYED" },
  { id: "product.update", title: "تعديل منتج", description: "تغيير بيانات منتج قائم", kind: "WRITE", risk: "MEDIUM", scopes: [COMMERCE_SCOPES.product![1]!], confirmation: true, idempotency: "KEYED" },
  { id: "product.delete", title: "حذف منتج", description: "حذف منتج من الكتالوج", kind: "WRITE", risk: "HIGH", scopes: [COMMERCE_SCOPES.product![1]!], confirmation: true, idempotency: "KEYED" },
  { id: "inventory.read", title: "قراءة المخزون", description: "قراءة الكمية المتاحة", kind: "READ", risk: "LOW", scopes: [COMMERCE_SCOPES.inventory![0]!] },
  { id: "inventory.update", title: "تعديل المخزون", description: "تغيير الكمية المتاحة", kind: "WRITE", risk: "HIGH", scopes: [COMMERCE_SCOPES.inventory![1]!], confirmation: true, idempotency: "KEYED" },
  { id: "price.read", title: "قراءة السعر", description: "قراءة السعر المعتمد من المصدر", kind: "READ", risk: "LOW", scopes: [COMMERCE_SCOPES.price![0]!] },
  { id: "price.update", title: "تعديل السعر", description: "تغيير سعر بيع", kind: "WRITE", risk: "HIGH", scopes: [COMMERCE_SCOPES.price![1]!], confirmation: true, idempotency: "KEYED" },
  { id: "cart.create", title: "إنشاء سلة", description: "إنشاء سلة شراء لدى التاجر", kind: "WRITE", risk: "MEDIUM", scopes: [COMMERCE_SCOPES.cart![1]!], idempotency: "KEYED" },
  { id: "cart.read", title: "قراءة سلة", description: "قراءة سلة قائمة", kind: "READ", risk: "LOW", scopes: [COMMERCE_SCOPES.cart![0]!] },
  { id: "cart.update", title: "تعديل سلة", description: "إضافة/تعديل/حذف عنصر", kind: "WRITE", risk: "MEDIUM", scopes: [COMMERCE_SCOPES.cart![1]!], idempotency: "KEYED" },
  { id: "checkout.prepare", title: "تحضير الدفع", description: "إنشاء جلسة دفع وتجهيز المراجعة (لا تنفيذ مالي)", kind: "EXECUTE", risk: "HIGH", scopes: [COMMERCE_SCOPES.checkout![1]!], confirmation: true, idempotency: "KEYED" },
  { id: "checkout.read", title: "قراءة جلسة الدفع", description: "قراءة حالة جلسة الدفع", kind: "READ", risk: "LOW", scopes: [COMMERCE_SCOPES.checkout![0]!] },
  { id: "checkout.redirect", title: "تسليم للتاجر", description: "توجيه المستخدم إلى صفحة دفع التاجر", kind: "EXECUTE", risk: "HIGH", scopes: [COMMERCE_SCOPES.checkout![1]!], confirmation: true },
  { id: "checkout.complete", title: "إكمال الدفع", description: "تأكيد إتمام الشراء من مصدر موثوق", kind: "EXECUTE", risk: "CRITICAL", scopes: [COMMERCE_SCOPES.checkout![1]!], confirmation: true, idempotency: "KEYED" },
  { id: "order.create", title: "إنشاء طلب", description: "تسجيل طلب لدى التاجر", kind: "WRITE", risk: "HIGH", scopes: [COMMERCE_SCOPES.order![1]!], confirmation: true, idempotency: "KEYED" },
  { id: "order.read", title: "قراءة طلب", description: "قراءة تفاصيل طلب", kind: "READ", risk: "LOW", scopes: [COMMERCE_SCOPES.order![0]!] },
  { id: "order.update", title: "تعديل طلب", description: "تغيير بيانات طلب", kind: "WRITE", risk: "HIGH", scopes: [COMMERCE_SCOPES.order![1]!], confirmation: true, idempotency: "KEYED" },
  { id: "order.cancel", title: "إلغاء طلب", description: "إلغاء طلب حيث يسمح التاجر", kind: "WRITE", risk: "HIGH", scopes: [COMMERCE_SCOPES.order![1]!], confirmation: true, idempotency: "KEYED" },
  { id: "shipment.read", title: "قراءة الشحنة", description: "قراءة حالة الشحنة", kind: "READ", risk: "LOW", scopes: [COMMERCE_SCOPES.shipment![0]!] },
  { id: "shipment.track", title: "تتبع الشحنة", description: "قراءة تتبع الشحنة من المصدر", kind: "READ", risk: "LOW", scopes: [COMMERCE_SCOPES.shipment![0]!] },
  { id: "customer.read", title: "قراءة العميل", description: "قراءة بيانات العميل لدى التاجر", kind: "READ", risk: "MEDIUM", scopes: [COMMERCE_SCOPES.customer![0]!] },
];

const GENERAL: Seed[] = [
  { id: "files.read", title: "قراءة ملفات", description: "قراءة ملف من خدمة تخزين", kind: "READ", risk: "LOW", scopes: ["files:read"] },
  { id: "files.write", title: "كتابة ملفات", description: "كتابة أو تعديل ملف", kind: "WRITE", risk: "MEDIUM", scopes: ["files:write"], confirmation: true, idempotency: "KEYED" },
  { id: "calendar.read", title: "قراءة التقويم", description: "قراءة الأحداث", kind: "READ", risk: "LOW", scopes: ["calendar:read"] },
  { id: "calendar.write", title: "كتابة التقويم", description: "إنشاء أو تعديل حدث", kind: "WRITE", risk: "MEDIUM", scopes: ["calendar:write"], confirmation: true, idempotency: "KEYED" },
  { id: "messages.read", title: "قراءة الرسائل", description: "قراءة رسائل", kind: "READ", risk: "MEDIUM", scopes: ["messages:read"] },
  { id: "messages.send", title: "إرسال رسالة", description: "إرسال رسالة نيابة عن المستخدم", kind: "EXECUTE", risk: "HIGH", scopes: ["messages:send"], confirmation: true, idempotency: "KEYED" },
  { id: "documents.read", title: "قراءة مستند", description: "قراءة مستند", kind: "READ", risk: "LOW", scopes: ["documents:read"] },
  { id: "documents.create", title: "إنشاء مستند", description: "إنشاء مستند جديد", kind: "WRITE", risk: "MEDIUM", scopes: ["documents:write"], confirmation: true, idempotency: "KEYED" },
  { id: "workflow.execute", title: "تنفيذ سير عمل", description: "تشغيل سير عمل خارجي", kind: "EXECUTE", risk: "HIGH", scopes: ["workflow:execute"], confirmation: true, idempotency: "KEYED" },
  { id: "reports.read", title: "قراءة تقارير", description: "قراءة تقرير", kind: "READ", risk: "LOW", scopes: ["reports:read"] },
];

export const CAPABILITY_CATALOG: readonly CapabilityDefinition[] = Object.freeze(
  [...COMMERCE, ...GENERAL].map((seed) => ({
    id: seed.id,
    family: (seed.id.includes(".") && COMMERCE.some((entry) => entry.id === seed.id) ? "COMMERCE" : "GENERAL") as "COMMERCE" | "GENERAL",
    title: seed.title,
    description: seed.description,
    kind: seed.kind,
    risk: seed.risk,
    requiresConfirmation: seed.confirmation ?? seed.kind !== "READ",
    idempotency: seed.idempotency ?? (seed.kind === "READ" ? "NONE" : "KEYED"),
    scopes: seed.scopes,
    financial: seed.id === "checkout.complete",
  })),
);

const BY_ID = new Map<string, CapabilityDefinition>(CAPABILITY_CATALOG.map((entry) => [entry.id, entry]));

export function isCanonicalCapability(value: unknown): value is CanonicalCapabilityId {
  return typeof value === "string" && BY_ID.has(value);
}

export function capabilityDefinition(id: CanonicalCapabilityId): CapabilityDefinition {
  const definition = BY_ID.get(id);
  if (!definition) throw new ConnectError("INVALID_REQUEST", `قدرة غير معروفة: ${id}`);
  return definition;
}

/** Validates a provider manifest: unknown ids are rejected, duplicates collapse. */
export function validateDeclaredCapabilities(input: readonly string[]): CanonicalCapabilityId[] {
  const seen = new Set<CanonicalCapabilityId>();
  for (const raw of input) {
    if (!isCanonicalCapability(raw)) {
      throw new ConnectError("INVALID_REQUEST", `التاجر أعلن قدرة غير معروفة: ${String(raw).slice(0, 60)}`);
    }
    seen.add(raw);
  }
  return [...seen].sort();
}

/**
 * A provider may only narrow the catalogue, never widen it: declaring `checkout.complete` does not
 * imply `checkout.prepare`, and a read scope never implies a write scope.
 */
export function scopeEscalation(declared: readonly CanonicalCapabilityId[], requested: readonly string[]): string[] {
  const allowed = new Set<string>();
  for (const id of declared) for (const scope of capabilityDefinition(id).scopes) allowed.add(scope);
  return requested.filter((scope) => !allowed.has(scope));
}

export function capabilitiesByFamily(family: "COMMERCE" | "GENERAL"): CapabilityDefinition[] {
  return CAPABILITY_CATALOG.filter((entry) => entry.family === family);
}

export function allCapabilityIds(): CanonicalCapabilityId[] {
  return [...CANONICAL_CAPABILITIES];
}
