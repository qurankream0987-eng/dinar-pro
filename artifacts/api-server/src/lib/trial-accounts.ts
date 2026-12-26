/**
 * Acceptance only (lib/sandbox-payments.ts): three trial people, a buyer, a seller and a driver, so the
 * owner can walk an order and its delivery from every side (owner request 2026-12-26).
 *
 *   - An admin asks for them in the conversation. Each request returns new sign-in links; nobody has a
 *     password for these accounts, and none of them has a role.
 *   - A link signs in once, within an hour, and only as a trial account. It is checked again on use, so a
 *     link means nothing on any deployment that is not staging with Whop's Sandbox.
 *   - Whoever is already signed in as themself is not signed out: the link asks for a private window.
 *   - The seller has two demo products, one delivered and one collected; the driver is approved here only
 *     because the account is ours. A real driver still waits for an admin.
 */
import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, inArray } from "drizzle-orm";
import { db, driverProfiles, markets, offers, policyAcceptances, policyConsentEvents, sessions, users } from "@workspace/db";
import { DEMO_CITY, demoListing, storePhotos } from "./demo-market";
import { signupConsentRows } from "./policy-lifecycle";
import { sandboxPaymentsEnabled } from "./sandbox-payments";

type Env = NodeJS.ProcessEnv;
export const TRIAL_PEOPLE = [
  { id: "trial-buyer", role: "مشترٍ", name: "مشترٍ تجريبي", number: "80000001" },
  { id: "trial-seller", role: "بائع", name: "بائع تجريبي", number: "80000002" },
  { id: "trial-driver", role: "سائق", name: "سائق تجريبي", number: "80000003" },
] as const;
const IDS = TRIAL_PEOPLE.map((person) => person.id as string);
const LINK_MS = 60 * 60_000;
const SELLER_ID = "trial-seller";
const PRODUCTS = [
  { id: "trial-listing-delivery", photo: "sofa", title: "طاولة يوصلها البائع", category: "furniture", jod: 12, fulfilment: "DELIVERY" },
  { id: "trial-listing-pickup", photo: "bike", title: "دراجة تُستلم من البائع", category: "sports", jod: 20, fulfilment: "PICKUP" },
] as const;

/** A link's row in `sessions` until it is used. The prefix keeps it apart from every signed-in session. */
const linkId = (token: string) => createHash("sha256").update(`trial-link:${token}`).digest("hex");

export async function trialSignInLinks(origin: string, now = new Date(), env: Env = process.env): Promise<{ role: string; url: string }[]> {
  if (!sandboxPaymentsEnabled(env)) return [];
  await storePhotos();
  return db.transaction(async (tx) => {
    const [market] = await tx.select().from(markets).where(eq(markets.id, "JO"));
    if (!market) return [];
    for (const person of TRIAL_PEOPLE) {
      await tx.insert(users).values({
        // Not a password hash: nobody can sign in with a password. The numbers are toll-free forms that no
        // person owns, so there is nobody to send a code to.
        id: person.id, displayName: person.name, phoneCountryCode: "+962", phoneNumber: person.number, normalizedPhone: `+962${person.number}`, phoneVerified: true,
        accountCountry: market.id, activeMarketId: market.id, passwordHash: `disabled:${randomBytes(24).toString("hex")}`, ...DEMO_CITY,
      }).onConflictDoUpdate({ target: users.id, set: { activeMarketId: market.id, updatedAt: now } });
      // What sign-up records for a real person, once per policy version, for these fictional ones.
      const consents = await signupConsentRows(person.id, tx, "PHONE");
      const added = await tx.insert(policyAcceptances).values(consents.map((row) => ({ userId: person.id, policyKey: row.policyKey, policyVersion: row.policyVersion }))).onConflictDoNothing().returning({ key: policyAcceptances.policyKey });
      const fresh = consents.filter((row) => added.some((one) => one.key === row.policyKey));
      if (fresh.length) await tx.insert(policyConsentEvents).values(fresh);
    }
    for (const product of PRODUCTS) {
      const values = await demoListing(tx, market, { ...product, sellerId: SELLER_ID, sellerName: "بائع تجريبي", about: "منتج تجريبي لتجربة الطلب والتوصيل فقط، وليس للبيع." }, now);
      await tx.insert(offers).values({ id: product.id, sellerId: SELLER_ID, marketId: market.id, ...values }).onConflictDoUpdate({ target: offers.id, set: values });
    }
    const driver = { status: "APPROVED", availability: "AVAILABLE", serviceCity: DEMO_CITY.city, vehicleType: "CAR", deliveryPriceNote: "2 دينار داخل عمان (تجريبي)", publicPhone: "+96280000003", publicPhoneConsentAt: now, updatedAt: now } as const;
    await tx.insert(driverProfiles).values({ id: "trial-driver-profile", userId: "trial-driver", marketId: market.id, ...driver })
      .onConflictDoUpdate({ target: [driverProfiles.userId, driverProfiles.marketId], set: driver });
    const links = [];
    for (const person of TRIAL_PEOPLE) {
      const token = randomBytes(32).toString("base64url");
      await tx.insert(sessions).values({ id: linkId(token), userId: person.id, expiresAt: new Date(now.getTime() + LINK_MS) });
      links.push({ role: person.role, url: `${origin}/api/auth/trial/${token}` });
    }
    return links;
  });
}

/** Spends the link and returns whose it was, or nothing when it is unknown, used or old. */
export async function spendTrialLink(token: string, now = new Date(), env: Env = process.env): Promise<typeof users.$inferSelect | undefined> {
  if (!sandboxPaymentsEnabled(env)) return undefined;
  const [spent] = await db.delete(sessions).where(and(eq(sessions.id, linkId(token)), inArray(sessions.userId, IDS), gt(sessions.expiresAt, now))).returning({ userId: sessions.userId });
  if (!spent) return undefined;
  const [user] = await db.select().from(users).where(eq(users.id, spent.userId));
  return user;
}
export const isTrialPerson = (userId: string) => IDS.includes(userId);

/** Signs every trial person out, ends unused links, and takes the products and the driver out of view. */
export async function removeTrialAccounts(now = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.delete(sessions).where(inArray(sessions.userId, IDS));
    await tx.update(offers).set({ status: "ARCHIVED", updatedAt: now }).where(and(eq(offers.sellerId, SELLER_ID), eq(offers.status, "PUBLISHED")));
    await tx.update(driverProfiles).set({ availability: "UNAVAILABLE", updatedAt: now }).where(eq(driverProfiles.userId, "trial-driver"));
  });
}
