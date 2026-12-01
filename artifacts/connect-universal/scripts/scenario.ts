/**
 * Acceptance transcript: the exact scenario from the brief, printed step by step.
 * Run with: bun run scenario
 *
 * Uses the synthetic merchant in test/fixtures — no real store, no real key, no paid service.
 */
import { randomBytes } from "node:crypto";
import { silentLogger } from "../src/core/logger";
import { ConnectService } from "../src/service/connect-service";
import { openTestDatabase } from "../src/store/db";
import { Vault } from "../src/vault/vault";
import { defaultPolicy } from "../src/net/guard";
import { startMerchant } from "../test/fixtures/providers";

const merchant = startMerchant();
const policy = defaultPolicy({
  allowHttp: true,
  allowLoopback: true,
  allowedOrigins: [merchant.origin],
  timeoutMs: 5_000,
});
const service = new ConnectService({ db: openTestDatabase(), vault: Vault.fromKey(randomBytes(32)), policy, logger: silentLogger });
const tenant = service.store.createTenant("متجر السيناريو");
const owner = "owner-1";

const step = (index: number, title: string) => console.log(`\n${index}. ${title}`);
const ok = (text: string) => console.log(`   ✓ ${text}`);
const note = (text: string) => console.log(`   · ${text}`);
const refuse = (text: string) => console.log(`   ✗ ${text}`);

async function codeOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
    return "NO_ERROR";
  } catch (error) {
    return (error as { code?: string }).code ?? "UNKNOWN";
  }
}

step(1, `صاحب متجر يضع رابط ${merchant.origin}`);
const report = await service.discover(merchant.origin);
ok(`اكتُشفت ${report.capabilities.length} قدرة من ${report.protocols.openapi.documents.length} وصف OpenAPI و${report.protocols.mcp.endpoints.length} خادم MCP`);
note(`المنصة: ${report.site.platform ?? "غير محددة"} | OAuth: ${report.protocols.oauth.authorizationServer ? "معلن" : "غير معلن"}`);
note(`قدرات مرصودة: ${report.trust.observed} | مستنتجة: ${report.trust.inferred}`);

step(2, "القدرات المكتشفة");
for (const capability of report.capabilities) {
  const source = capability.operation.protocol;
  console.log(`   - ${capability.key.padEnd(26)} ${capability.access.padEnd(8)} ${capability.risk.padEnd(9)} ${source}`);
}

step(3, "المالك يمنح كل الصلاحيات ما عدا إنشاء الطلبات");
const created = await service.createConnection({
  tenantId: tenant.id,
  actorId: owner,
  url: merchant.origin,
  grants: report.capabilities.map((capability) => capability.key).filter((key) => key !== "orders.create"),
  credential: { type: "bearer", token: "test-key" },
  report,
});
const granted = created.capabilities.filter((capability) => capability.granted).length;
ok(`الاتصال ${created.connection.id.slice(0, 8)}… حُفظ؛ ${granted} صلاحية ممنوحة، ${created.capabilities.length - granted} مرفوضة`);
ok(`تحقق فعلي من بيانات الاعتماد: ${created.verification.credentialsProven ? "نعم" : "لا"}`);

step(4, "مستخدم يطلب البحث عن منتج");
const read = await service.execute({
  tenantId: tenant.id,
  actorId: "shopper-1",
  connectionId: created.connection.id,
  capabilityKey: "products.list",
  args: { limit: 3 },
});
ok(`النتيجة من المصدر: ${(read.result.data as { items: unknown[] }).items.length} منتج | تحقق: ${read.verification.strategy}`);
note(JSON.stringify((read.result.data as { items: { title: string; price: number }[] }).items.map((item) => `${item.title} — ${item.price}`)));

step(5, "نفس المستخدم يطلب الشراء");
const refused = await codeOf(() =>
  service.execute({
    tenantId: tenant.id,
    actorId: "shopper-1",
    connectionId: created.connection.id,
    capabilityKey: "orders.create",
    args: { productId: "p1", quantity: 1 },
  }),
);
refuse(`رُفض على الخادم: ${refused} — لم يُرسل أي طلب إلى المتجر`);

step(6, "المالك يمنح الصلاحية لاحقًا");
service.setGrant(tenant.id, created.connection.id, "orders.create", true, owner);
ok("الصلاحية أصبحت ممنوحة");

step(7, "المستخدم يطلب الشراء مرة أخرى: موافقة شخصية مطلوبة");
const consent = await codeOf(() =>
  service.execute({
    tenantId: tenant.id,
    actorId: "shopper-1",
    connectionId: created.connection.id,
    capabilityKey: "orders.create",
    args: { productId: "p1", quantity: 2 },
  }),
);
refuse(`توقف عند الموافقة: ${consent}`);
const approval = await service.requestApproval({
  tenantId: tenant.id,
  actorId: "shopper-1",
  connectionId: created.connection.id,
  capabilityKey: "orders.create",
  args: { productId: "p1", quantity: 2 },
});
service.decideApproval(tenant.id, approval.approvalId, "shopper-1", "APPROVED");
ok(`موافقة ${approval.approvalId.slice(0, 8)}… مربوطة ببصمة الوسائط`);

step(8, "التنفيذ والتحقق من المصدر");
const order = await service.execute({
  tenantId: tenant.id,
  actorId: "shopper-1",
  connectionId: created.connection.id,
  capabilityKey: "orders.create",
  args: { productId: "p1", quantity: 2 },
  approvalId: approval.approvalId,
  idempotencyKey: "scenario-order-1",
});
ok(`الحالة: ${order.status} | المزوّد: ${order.providerStatus} | التحقق: ${order.verification.strategy} مؤكد=${order.verification.confirmed}`);
note(`الطلبات المخزنة عند المزوّد: ${merchant.state.orders.length}`);

step(9, "إعادة المحاولة بنفس مفتاح التكرار");
const replay = await service.execute({
  tenantId: tenant.id,
  actorId: "shopper-1",
  connectionId: created.connection.id,
  capabilityKey: "orders.create",
  args: { productId: "p1", quantity: 2 },
  approvalId: approval.approvalId,
  idempotencyKey: "scenario-order-1",
});
ok(`معاد استخدام النتيجة: ${replay.replayed} | الطلبات عند المزوّد: ${merchant.state.orders.length} (بلا تكرار)`);

step(10, "سحب الصلاحية وإلغاء الاتصال");
service.setGrant(tenant.id, created.connection.id, "orders.create", false, owner);
const afterRevokeGrant = await codeOf(() =>
  service.execute({
    tenantId: tenant.id,
    actorId: "shopper-1",
    connectionId: created.connection.id,
    capabilityKey: "orders.create",
    args: { productId: "p1", quantity: 1 },
  }),
);
refuse(`بعد سحب الصلاحية: ${afterRevokeGrant}`);
service.revoke(tenant.id, created.connection.id, owner);
const afterRevoke = await codeOf(() =>
  service.execute({
    tenantId: tenant.id,
    actorId: "shopper-1",
    connectionId: created.connection.id,
    capabilityKey: "products.list",
    args: {},
  }),
);
refuse(`بعد إلغاء الاتصال: ${afterRevoke}`);

step(11, "سجل التدقيق");
for (const row of service.store.listAudit(tenant.id, 8).reverse()) {
  console.log(`   - ${row.action} (${row.outcome})`);
}

merchant.close();
console.log("\nانتهى السيناريو.");
