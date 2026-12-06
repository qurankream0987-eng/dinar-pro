/**
 * Business discovery in the conversation: the explicit phrase route and the `searchBusinesses`
 * model tool share this one read. The answer is a server-composed entity card (or a results card
 * of several), built from published, verified records only. Nothing is booked, called or bought
 * here: the card's call button is a tel: link to a number the owner published, and its page link
 * opens the business's DINAR page.
 */
import { randomUUID } from "node:crypto";
import { composeEntityDirectory, type EntityKind, type EntityLocale } from "@workspace/api-zod/entity-card";
import { searchPublicBusinesses } from "../lib/business-directory";
import { logger } from "../lib/logger";
import type { ToolResult } from "./tool-registry";

type Market = Parameters<typeof searchPublicBusinesses>[0];

const localeOf = (text: string): EntityLocale => (/[؀-ۿ]/u.test(text) ? "ar" : "en");

export async function businessDirectoryTurn(
  market: Market,
  input: { query: string; categories?: string[]; kind?: EntityKind },
): Promise<{ tool: string; version: number; result: ToolResult }> {
  const query = input.query.trim().slice(0, 120);
  const locale = localeOf(query);
  let cards: Awaited<ReturnType<typeof searchPublicBusinesses>> = [];
  let failed = false;
  try {
    cards = await searchPublicBusinesses(market, { query, ...(input.categories ? { categories: input.categories } : {}), ...(input.kind ? { kind: input.kind } : {}) });
  } catch (error) {
    failed = true;
    logger.warn({ reason: error instanceof Error ? error.message.slice(0, 200) : "unknown" }, "business directory read failed");
  }
  const ar = locale === "ar";
  const broadened = Boolean(cards.broadened);
  const title = broadened ? (ar ? "لا تطابق تام؛ أنشطة من النوع نفسه" : "No exact match; businesses of the same kind") : undefined;
  const displaySurface = composeEntityDirectory(cards, locale, failed ? { state: "UNAVAILABLE" } : title ? { title } : {});
  const prompt = failed
    ? ar ? "تعذّر البحث في الأنشطة الآن؛ لم أعرض أي نتيجة غير مؤكدة." : "Business search is unavailable right now; I showed no unconfirmed result."
    : cards.length
      ? broadened
        ? ar
          ? "لم أجد نشاطًا يطابق كل ما طلبته؛ هذه أنشطة منشورة وموثّقة من النوع نفسه فقط، وليست مطابقة تامة."
          : "Nothing matched every detail you asked for; these are published, verified businesses of the same kind only, not exact matches."
        : ar
        ? "هذه أنشطة منشورة وموثّقة في جاسم. الأرقام الظاهرة نشرها أصحابها للعامة؛ الأسعار كما أعلنها النشاط."
        : "These are published, verified businesses on Jassim. Phone numbers shown were published by their owners; prices are as declared."
      : ar
        ? "لا توجد أنشطة منشورة وموثّقة تطابق طلبك في هذا السوق حاليًا؛ لم أختلق نتائج أو أرقامًا."
        : "No published, verified business matches your request in this market yet; I did not invent results or numbers.";
  return {
    tool: "searchBusinesses",
    version: 1,
    result: {
      kind: "SURFACE",
      surface: "BUSINESS_DIRECTORY",
      resultSetId: randomUUID(),
      resourceIds: cards.map((card) => card.id),
      displaySurface,
      prompt,
      query: { kind: "BUSINESS_DIRECTORY", text: query, count: cards.length },
      listings: [],
    },
  };
}
