import { and, eq, sql } from "drizzle-orm";
import { db, offers } from "@workspace/db";

/** True when the whole message is the title of something published in this market («تجريبي — » aside). */
export async function namesListingTitle(message: string, marketId: string): Promise<boolean> {
  const said = message.replace(/\s+/gu, " ").replace(/[؟?!.،,]+$/u, "").trim();
  // One or two words («طلباتي», «سلة التسوق») are commands and ordinary searches, which have their own reading.
  const words = said.split(" ").length;
  if (words < 3 || words > 12 || said.length > 120) return false;
  const [row] = await db.select({ id: offers.id }).from(offers)
    .where(and(eq(offers.marketId, marketId), eq(offers.status, "PUBLISHED"), sql`regexp_replace(${offers.data}->>'title', '^تجريبي — ', '') = ${said}`)).limit(1);
  return Boolean(row);
}
