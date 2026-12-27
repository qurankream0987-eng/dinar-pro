/** «أضف المنتجات التجريبية» / «احذف المنتجات التجريبية»: an admin's own words, on Acceptance only (lib/demo-market.ts). */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, users } from "@workspace/db";
import { addDemoMarket, removeDemoMarket } from "../lib/demo-market";
import { configuredAppOrigin } from "../lib/subscription-checkout";
import { isTrialPerson, removeTrialAccounts, trialEntryUntil, trialSignInLinks } from "../lib/trial-accounts";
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
  const match = /^(?:يا\s+)?(?:جاسم\s+)?(?:(اعطني|عطني|اعطيني|عطيني|هات|هاتلي|جيب|جيبلي|ارسل|ارسلي|انشئ|انشاء|سوي|اعمل|اعملي|افتح|اعرض|وين|اين|اريد|ابغي|ابغى|بدي|ابي|احتاج|احذف|امسح|اقفل)\s+)?(?:لي\s+)?(?:(?:كل|رابط|روابط|رابطي)\s+)?(?:دخول\s+)?(?:ل)?(?:ال)?(?:حساب|حسابات|حسابين|حسابي)\s+(?:ال)?(?:لل?)?(?:تجريبي(?:[هة]|ين)?|تجرب[هة]|اختبار)(?:\s+(?:لو سمحت|من فضلك))?$/u.exec(said);
  return match ? (/^(?:احذف|امسح|اقفل)$/u.test(match[1] ?? "") ? "REMOVE" : "LINKS") : undefined;
}
const advice = (tool: string, prompt: string) => ({
  tool,
  version: 1 as const,
  result: { kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), query: {}, listings: [], prompt, advice: { kind: "GROUNDED_ADVICE", scope: "DINAR_INTERNAL", topic: "ADS" } } as unknown as ToolResult,
});

const ownerAccount = (actorId: string) => (process.env.OWNER_IDS ?? "").split(",").map((id) => id.trim()).filter(Boolean).includes(actorId);

async function trialLinks(until?: Date) {
  const origin = configuredAppOrigin();
  if (!origin) return advice("trialAccounts", "عنوان الموقع (APP_ORIGIN) غير مضبوط على هذا الخادم، فلا أستطيع إنشاء روابط الدخول.");
  const links = await trialSignInLinks(origin, new Date(), process.env, until);
  return advice("trialAccounts", [
    "حسابات التجربة جاهزة. انسخ كل رابط وافتحه في نافذة خاصة أو متصفح آخر، حتى يبقى حسابك مفتوحًا هنا. كل رابط يعمل مرة واحدة خلال ساعة:",
    ...links.map((link) => `- [ادخل كـ${link.role}](${link.url})`),
    "من حساب المشتري ابحث عن «طاولة يوصلها البائع» واطلبها، ثم اقبلها من حساب البائع واختر السائق.",
  ].join("\n"));
}

/** A live test's open window (lib/trial-accounts.ts): links only, for a visitor or a trial person, never someone's own account. */
export async function trialEntryTurn(message: string) {
  const until = trialAccountsIntent(message) === "LINKS" ? trialEntryUntil() : undefined;
  return until ? trialLinks(until) : null;
}

export async function executeDemoMarketTurn(input: { actorId?: string; message: string }) {
  const intent = demoMarketIntent(input.message);
  const trial = trialAccountsIntent(input.message);
  if ((!intent && !trial) || !input.actorId || !sandboxPaymentsEnabled()) return null;
  if (isTrialPerson(input.actorId)) {
    const entry = await trialEntryTurn(input.message);
    if (entry) return entry;
  }
  const [actor] = await db.select({ role: users.role, status: users.status }).from(users).where(eq(users.id, input.actorId));
  if (actor?.status !== "ACTIVE") return null;
  // The owner's account may carry its authority in OWNER_IDS instead of the ADMIN role.
  if (actor.role !== "ADMIN" && !ownerAccount(input.actorId))
    return advice("trialAccounts", trial
      ? "حسابات التجربة تُعطى من حساب المدير فقط، والحساب المفتوح الآن ليس حساب مدير. ادخل بحساب المدير ثم اكتب «أعطني حسابات التجربة»."
      : "المنتجات التجريبية يضيفها ويحذفها حساب المدير فقط، والحساب المفتوح الآن ليس حساب مدير.");
  if (trial === "REMOVE") {
    await removeTrialAccounts();
    return advice("trialAccounts", "أغلقت حسابات التجربة وأخفيت منتجاتها. لإعادتها اكتب «أعطني حسابات التجربة».");
  }
  if (trial) return trialLinks();
  const count = intent === "ADD" ? await addDemoMarket() : await removeDemoMarket();
  return advice("demoMarket", intent === "ADD"
    ? `أضفت المنتجات التجريبية (${count}) بإعلانات مختلفة لمدة 30 يومًا. لحذفها كلها اكتب «احذف المنتجات التجريبية».`
    : count ? `حذفت المنتجات التجريبية (${count}) وأوقفت إعلاناتها. لإعادتها اكتب «أضف المنتجات التجريبية».` : "لا توجد منتجات تجريبية معروضة الآن.");
}
