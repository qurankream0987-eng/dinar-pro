/**
 * Jassim Connect status from the one conversation (owner request 2026-12-30, batch 4 of
 * «تحكّم جاسم الكامل», flag DINAR_CHAT_FULL_CONTROL, off by default). The Connect page kept the
 * account status and diagnostics; these two now answer in the chat too:
 *  - «حالة ربط متجري» / «حالة كونكت» → each of the owner's Connect businesses: status, verified
 *    site, whether buying is open, products shown.
 *  - «شخّص ربط متجري» / «ليش متجري ما يظهر» → the owner diagnostics of each business: every
 *    integration's state, site proof, last successful sync, hidden or stale products.
 * Read only and owner-scoped through the same authorities as the page; secrets are never read.
 */
import { randomUUID } from "node:crypto";
import { ProductControlPayload } from "@workspace/api-zod/conversation-runtime";
import { connectDiagnostics } from "../connect/diagnostics";
import { listConnectPartners } from "../connect/partners";
import { lastSupplierPrices, supplierSyncEnabled } from "../connect/supplier-sync";
import type { marketFor } from "../lib/markets";
import { fullControlEnabled } from "./settings-control-turn";
import type { ToolResult } from "./tool-registry";

type Market = Awaited<ReturnType<typeof marketFor>>;
type Turn = { tool: string; version: number; result: ToolResult };

const TARGET = String.raw`(?:ربط\s+)?(?:متجري|موقعي|نشاطي|شركتي|كونكت|كونيكت|connect|جاسم\s+كونكت)`;
const STATUS = new RegExp(`^(?:(?:ما|شو|وش|ايش|كيف)\\s+)?(?:هي\\s+)?(?:حاله|وضع)\\s+${TARGET}$`, "iu");
const DIAGNOSE = new RegExp(`^(?:شخص|تشخيص)\\s+${TARGET}$|^(?:ليش|لماذا|ليه)\\s+(?:متجري|موقعي|منتجات\\s+(?:متجري|موقعي))\\s+(?:ما|لا|مش)\\s+(?:يشتغل|تشتغل|يظهر|تظهر|بتظهر|يبين|تبين)$`, "iu");

const PARTNER_STATUS: Record<string, string> = {
  ACTIVE: "فعّال", APPROVED: "فعّال", PENDING_REVIEW: "قيد مراجعة فريق جاسم", DRAFT: "لم يكتمل التسجيل",
  SUSPENDED: "موقوف", REJECTED: "مرفوض", PAUSED: "متوقف مؤقتًا",
};
const INTEGRATION_STATUS: Record<string, string> = {
  APPROVED: "معتمد", PENDING_REVIEW: "قيد المراجعة", DRAFT: "مسودة", SUSPENDED: "موقوف", REJECTED: "مرفوض", REVOKED: "ملغى",
};
const label = (map: Record<string, string>, value: string) => map[value] ?? value;
const day = (iso: string | null) => (iso ? iso.slice(0, 10) : "لم يحدث بعد");

function notice(title: string, lines: string[], tone: "INFO" | "UNAVAILABLE" = "INFO", options?: { label: string; message: string }[]): Turn {
  const control = ProductControlPayload.parse({ view: "CONTROL_NOTICE", tone, title, lines: lines.slice(0, 6).map((line) => line.slice(0, 240)), ...(options?.length ? { options: options.slice(0, 6) } : {}) });
  return { tool: "productControl", version: 1, result: { kind: "SURFACE", surface: "CONTROL_NOTICE", resultSetId: randomUUID(), prompt: [title, ...lines].join(" "), query: {}, listings: [], control } };
}

/** Pure: «حالة ربط متجري», «شخّص ربط متجري». */
export function connectStatusAsk(text: string): boolean {
  const clean = text.replace(/^(?:جاسم|يا\s+جاسم)\s+/u, "").trim();
  return DIAGNOSE.test(clean) || STATUS.test(clean);
}

export async function executeConnectStatusTurn(input: { actorId: string; market: Market }, text: string, env: NodeJS.ProcessEnv = process.env): Promise<Turn | null> {
  if (!fullControlEnabled(env)) return null;
  const clean = text.replace(/^(?:جاسم|يا\s+جاسم)\s+/u, "").trim();
  const diagnose = DIAGNOSE.test(clean);
  if (!diagnose && !STATUS.test(clean)) return null;
  const partners = await listConnectPartners(input.actorId, input.market.id);
  if (!partners.length)
    return notice("لا يوجد نشاط مربوط بجاسم Connect", ["لم تربط متجرًا أو شركة في هذا السوق بعد."], "UNAVAILABLE", [{ label: "اربط متجري", message: "اربط متجري" }]);
  if (!diagnose) {
    const lines = await Promise.all(partners.slice(0, 5).map(async (partner) => {
      const p = partner as { id: string; displayName: string; status: string; participation?: { canSell?: boolean; reasons?: string[] } };
      const prices = supplierSyncEnabled(env) ? await lastSupplierPrices(p.id) : undefined;
      return `«${p.displayName}»: ${label(PARTNER_STATUS, p.status)}.${prices ? ` آخر قراءة لأسعار نظامك ${day(prices.at.toISOString())}: عُدّل ${prices.updated}، وينتظر مراجعتك ${prices.held}.` : ""}`;
    }));
    return notice("حالة ربطك بجاسم Connect", [...lines, "للتفاصيل: «شخّص ربط متجري»."], "INFO", [{ label: "شخّص الربط", message: "شخّص ربط متجري" }]);
  }
  const lines: string[] = [];
  for (const partner of partners.slice(0, 3) as { id: string; displayName: string; status: string }[]) {
    try {
      const report = await connectDiagnostics({ id: input.actorId }, input.market as never, partner.id, {});
      const parts = report.integrations.slice(0, 2).map((integration) =>
        `${integration.name}: ${label(INTEGRATION_STATUS, integration.status)}، إثبات الموقع ${integration.proofCurrentlyValid ? "ساري" : "غير ساري"}، آخر مزامنة ${day(integration.lastSuccessfulIngressAt)}، معروض ${integration.catalog.published} ومخفي ${integration.catalog.hidden} وقديم ${integration.catalog.stale}`,
      );
      lines.push(`«${partner.displayName}» (${label(PARTNER_STATUS, partner.status)}): ${parts.length ? parts.join(" · ") : "لا توجد أنظمة مربوطة بعد"}.`);
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (!status || status >= 500) throw error;
      lines.push(`«${partner.displayName}»: التشخيص متاح لمالك النشاط وحده.`);
    }
  }
  return notice("تشخيص ربط متجرك", [...lines, "لم يتغير شيء. لإعادة التحقق من موقعك قل «تحقق من موقعي»."], "INFO", [{ label: "تحقق من موقعي", message: "تحقق من موقعي" }]);
}
