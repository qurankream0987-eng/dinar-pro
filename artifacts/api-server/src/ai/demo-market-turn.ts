/** «أضف المنتجات التجريبية» / «احذف المنتجات التجريبية»: an admin's own words, on Acceptance only (lib/demo-market.ts). */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, users } from "@workspace/db";
import { addDemoMarket, removeDemoMarket } from "../lib/demo-market";
import { configuredAppOrigin } from "../lib/subscription-checkout";
import { removeTrialAccounts, trialSignInLinks } from "../lib/trial-accounts";
import { sandboxPaymentsEnabled } from "../lib/sandbox-payments";
import { normalizeSearch } from "./search-context";
import type { ToolResult } from "./tool-registry";

export function demoMarketIntent(message: string): "ADD" | "REMOVE" | undefined {
  const said = normalizeSearch(message).replace(/[؟?!.،]+$/u, "").trim();
  const match = /^(?:جاسم\s+)?(اضف|ضيف|رجع|احذف|امسح|شيل)\s+(?:كل\s+)?(?:ال)?منتجات\s+(?:ال)?تجريبي[هة]$/u.exec(said);
  return match ? (/^(?:اضف|ضيف|رجع)$/u.test(match[1]!) ? "ADD" : "REMOVE") : undefined;
}

/** «أعطني حسابات التجربة» / «احذف حسابات التجربة» (lib/trial-accounts.ts). */
export function trialAccountsIntent(message: string): "LINKS" | "REMOVE" | undefined {
  const said = normalizeSearch(message).replace(/[؟?!.،]+$/u, "").trim();
  const match = /^(?:جاسم\s+)?(?:(اعطني|عطني|هات|انشئ|اعمل|افتح|اريد|بدي|ابي|احذف|امسح|اقفل)\s+)?(?:لي\s+)?(?:روابط\s+)?(?:ال)?حسابات\s+(?:ال)?(?:تجريبي[هة]|تجرب[هة])$/u.exec(said);
  return match ? (/^(?:احذف|امسح|اقفل)$/u.test(match[1] ?? "") ? "REMOVE" : "LINKS") : undefined;
}
const advice = (tool: string, prompt: string) => ({
  tool,
  version: 1 as const,
  result: { kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), query: {}, listings: [], prompt, advice: { kind: "GROUNDED_ADVICE", scope: "DINAR_INTERNAL", topic: "ADS" } } as unknown as ToolResult,
});

export async function executeDemoMarketTurn(input: { actorId?: string; message: string }) {
  const intent = demoMarketIntent(input.message);
  const trial = trialAccountsIntent(input.message);
  if ((!intent && !trial) || !input.actorId || !sandboxPaymentsEnabled()) return null;
  const [actor] = await db.select({ role: users.role, status: users.status }).from(users).where(eq(users.id, input.actorId));
  if (actor?.role !== "ADMIN" || actor.status !== "ACTIVE") return null;
  if (trial === "REMOVE") {
    await removeTrialAccounts();
    return advice("trialAccounts", "أغلقت حسابات التجربة وأخفيت منتجاتها. لإعادتها اكتب «أعطني حسابات التجربة».");
  }
  if (trial) {
    const origin = configuredAppOrigin();
    if (!origin) return advice("trialAccounts", "عنوان الموقع (APP_ORIGIN) غير مضبوط على هذا الخادم، فلا أستطيع إنشاء روابط الدخول.");
    const links = await trialSignInLinks(origin);
    return advice("trialAccounts", [
      "حسابات التجربة جاهزة. انسخ كل رابط وافتحه في نافذة خاصة أو متصفح آخر، حتى يبقى حسابك مفتوحًا هنا. كل رابط يعمل مرة واحدة خلال ساعة:",
      ...links.map((link) => `- [ادخل كـ${link.role}](${link.url})`),
      "من حساب المشتري ابحث عن «طاولة يوصلها البائع» واطلبها، ثم اقبلها من حساب البائع واختر السائق.",
    ].join("\n"));
  }
  const count = intent === "ADD" ? await addDemoMarket() : await removeDemoMarket();
  return advice("demoMarket", intent === "ADD"
    ? `أضفت المنتجات التجريبية (${count}) بإعلانات مختلفة لمدة 30 يومًا. لحذفها كلها اكتب «احذف المنتجات التجريبية».`
    : count ? `حذفت المنتجات التجريبية (${count}) وأوقفت إعلاناتها. لإعادتها اكتب «أضف المنتجات التجريبية».` : "لا توجد منتجات تجريبية معروضة الآن.");
}
