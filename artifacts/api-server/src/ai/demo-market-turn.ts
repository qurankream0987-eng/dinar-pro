/** «أضف المنتجات التجريبية» / «احذف المنتجات التجريبية»: an admin's own words, on Acceptance only (lib/demo-market.ts). */
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, users } from "@workspace/db";
import { addDemoMarket, removeDemoMarket } from "../lib/demo-market";
import { sandboxPaymentsEnabled } from "../lib/sandbox-payments";
import { normalizeSearch } from "./search-context";
import type { ToolResult } from "./tool-registry";

export function demoMarketIntent(message: string): "ADD" | "REMOVE" | undefined {
  const said = normalizeSearch(message).replace(/[؟?!.،]+$/u, "").trim();
  const match = /^(?:جاسم\s+)?(اضف|ضيف|رجع|احذف|امسح|شيل)\s+(?:كل\s+)?(?:ال)?منتجات\s+(?:ال)?تجريبي[هة]$/u.exec(said);
  return match ? (/^(?:اضف|ضيف|رجع)$/u.test(match[1]!) ? "ADD" : "REMOVE") : undefined;
}

export async function executeDemoMarketTurn(input: { actorId?: string; message: string }) {
  const intent = demoMarketIntent(input.message);
  if (!intent || !input.actorId || !sandboxPaymentsEnabled()) return null;
  const [actor] = await db.select({ role: users.role, status: users.status }).from(users).where(eq(users.id, input.actorId));
  if (actor?.role !== "ADMIN" || actor.status !== "ACTIVE") return null;
  const count = intent === "ADD" ? await addDemoMarket() : await removeDemoMarket();
  return {
    tool: "demoMarket",
    version: 1 as const,
    result: {
      kind: "SURFACE", surface: "ADVICE", resultSetId: randomUUID(), query: {}, listings: [],
      prompt: intent === "ADD"
        ? `أضفت المنتجات التجريبية (${count}) بإعلانات مختلفة لمدة 30 يومًا. لحذفها كلها اكتب «احذف المنتجات التجريبية».`
        : count ? `حذفت المنتجات التجريبية (${count}) وأوقفت إعلاناتها. لإعادتها اكتب «أضف المنتجات التجريبية».` : "لا توجد منتجات تجريبية معروضة الآن.",
      advice: { kind: "GROUNDED_ADVICE", scope: "DINAR_INTERNAL", topic: "ADS" },
    } as unknown as ToolResult,
  };
}
