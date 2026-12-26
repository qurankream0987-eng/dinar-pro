/**
 * Fewer manual steps in an order (owner decision 2026-12-26). A buyer may keep their address, phone
 * and payment for the next order; a seller may accept orders automatically. Both are the account's own
 * choice, off until made, one row per account, and deleted with the account.
 */
import { eq } from "drizzle-orm";
import { accountOrderPreferences, db, users } from "@workspace/db";
import { directOrdersEnabled } from "./commerce-mode";

export type SavedOrderDetails = { name: string; city: string | null; area: string | null; details: string | null; phone: string | null; method: string | null };

export async function savedOrderDetails(userId: string): Promise<SavedOrderDetails | null> {
  if (!directOrdersEnabled()) return null;
  const [row] = await db.select({ kept: accountOrderPreferences, name: users.displayName }).from(accountOrderPreferences).innerJoin(users, eq(users.id, accountOrderPreferences.userId)).where(eq(accountOrderPreferences.userId, userId));
  if (!row?.kept.buyerSavedAt) return null;
  const { city, area, details, phone, paymentMethod } = row.kept;
  return { name: row.name, city, area, details, phone, method: paymentMethod };
}

async function write(userId: string, values: Partial<typeof accountOrderPreferences.$inferInsert>) {
  const set = { ...values, updatedAt: new Date() };
  await db.insert(accountOrderPreferences).values({ userId, ...set }).onConflictDoUpdate({ target: accountOrderPreferences.userId, set });
}

/** An order without an address (pickup, digital) keeps the address saved before. */
export async function saveOrderDetails(userId: string, given: { phone: string; method: string; city?: string; area?: string; details?: string }) {
  await write(userId, { phone: given.phone, paymentMethod: given.method, buyerSavedAt: new Date(), ...(given.city ? { city: given.city, area: given.area, details: given.details } : {}) });
}

export async function forgetOrderDetails(userId: string) {
  await db.update(accountOrderPreferences).set({ city: null, area: null, details: null, phone: null, paymentMethod: null, buyerSavedAt: null, updatedAt: new Date() }).where(eq(accountOrderPreferences.userId, userId));
}

export async function autoAcceptOn(userId: string): Promise<boolean> {
  const [row] = await db.select({ on: accountOrderPreferences.autoAccept }).from(accountOrderPreferences).where(eq(accountOrderPreferences.userId, userId));
  return row?.on === true;
}

export const setAutoAccept = (userId: string, on: boolean) => write(userId, { autoAccept: on, autoAcceptAt: on ? new Date() : null });
