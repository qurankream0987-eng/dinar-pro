/**
 * Acceptance only (lib/sandbox-payments.ts): three trial people, a buyer, a seller and a driver, so the
 * owner can walk an order and its delivery from every side (owner request 2026-12-26).
 *
 *   - An admin asks for them in the conversation. Each request returns new sign-in links; nobody has a
 *     password for these accounts, and none of them has a role.
 *   - A link signs in for an hour at most, only as a trial account, and may be opened again after signing
 *     out. The trial's end or its removal ends the link too. It is checked again on use, so a
 *     link means nothing on any deployment that is not staging with Whop's Sandbox.
 *   - For a live test nobody has to hand links over: while `trialEntryUntil` is open, a visitor (or a trial
 *     person) who asks gets the same links. It ends by itself and takes every trial session with it.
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
  { id: "trial-listing-delivery", photo: "woodTable", title: "طاولة يوصلها البائع", category: "home", jod: 12, fulfilment: "DELIVERY" },
  { id: "trial-listing-pickup", photo: "bike", title: "دراجة تُستلم من البائع", category: "sports", jod: 20, fulfilment: "PICKUP" },
] as const;

const ENTRY_MAX_MS = 24 * 60 * 60_000;
/**
 * DINAR_TRIAL_ENTRY_UNTIL is an end time, never on/off: absent means closed, and so does one that has passed or
 * is more than a day ahead. The environment is checked three more ways (staging with the provider's Sandbox, the
 * host's own environment name, the site's address), so a value copied to production opens nothing there.
 */
export function trialEntryUntil(now = new Date(), env: Env = process.env): Date | undefined {
  if (!sandboxPaymentsEnabled(env) || env.RAILWAY_ENVIRONMENT_NAME?.trim().toLowerCase() === "production") return undefined;
  if (/^https?:\/\/([^/]+\.)?jassimai\.com(:\d+)?(\/|$)/iu.test(env.APP_ORIGIN?.trim() ?? "")) return undefined;
  const said = env.DINAR_TRIAL_ENTRY_UNTIL?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?Z$/u.test(said)) return undefined;
  const left = Date.parse(said) - now.getTime();
  return left > 0 && left <= ENTRY_MAX_MS ? new Date(said) : undefined;
}

/** A link's row in `sessions` until it ends. The prefix keeps it apart from every signed-in session. */
const linkId = (token: string) => createHash("sha256").update(`trial-link:${token}`).digest("hex");

export async function trialSignInLinks(origin: string, now = new Date(), env: Env = process.env, until?: Date): Promise<{ role: string; url: string }[]> {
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
      const values = await demoListing(tx, market, { ...product, sellerId: SELLER_ID, sellerName: "بائع تجريبي", about: "منتج تجريبي: اطلبه لتجربة الشراء والتوصيل، ولا يصلك منتج حقيقي." }, now);
      await tx.insert(offers).values({ id: product.id, sellerId: SELLER_ID, marketId: market.id, ...values }).onConflictDoUpdate({ target: offers.id, set: values });
    }
    const driver = { status: "APPROVED", availability: "AVAILABLE", serviceCity: DEMO_CITY.city, vehicleType: "CAR", deliveryPriceNote: "2 دينار داخل عمان (تجريبي)", publicPhone: "+96280000003", publicPhoneConsentAt: now, updatedAt: now } as const;
    await tx.insert(driverProfiles).values({ id: "trial-driver-profile", userId: "trial-driver", marketId: market.id, ...driver })
      .onConflictDoUpdate({ target: [driverProfiles.userId, driverProfiles.marketId], set: driver });
    const links = [];
    for (const person of TRIAL_PEOPLE) {
      const token = randomBytes(32).toString("base64url");
      await tx.insert(sessions).values({ id: linkId(token), userId: person.id, expiresAt: new Date(Math.min(now.getTime() + LINK_MS, until?.getTime() ?? Infinity)) });
      links.push({ role: person.role, url: `${origin}/api/auth/trial/${token}` });
    }
    return links;
  });
}

/** A stored reply keeps no sign-in link that has ended: it says how to get new ones. */
export const withoutEndedTrialLinks = (body: string, sentAt: Date, now = new Date()) =>
  body.includes("/api/auth/trial/") && now.getTime() - sentAt.getTime() >= LINK_MS
    ? "انتهت روابط حسابات التجربة هذه. لروابط جديدة اكتب «أعطني حسابات التجربة»."
    : body;

/** Whose link this is, or nothing when it is unknown or has ended. */
export async function trialLinkPerson(token: string, now = new Date(), env: Env = process.env): Promise<typeof users.$inferSelect | undefined> {
  if (!sandboxPaymentsEnabled(env)) return undefined;
  const [link] = await db.select({ userId: sessions.userId }).from(sessions).where(and(eq(sessions.id, linkId(token)), inArray(sessions.userId, IDS), gt(sessions.expiresAt, now)));
  if (!link) return undefined;
  const [user] = await db.select().from(users).where(eq(users.id, link.userId));
  return user;
}
/** While the live test's window is open, a trial session ends when it does. */
export async function endWithTrialEntry(userId: string) {
  const until = trialEntryUntil();
  if (until) await db.update(sessions).set({ expiresAt: until }).where(and(eq(sessions.userId, userId), gt(sessions.expiresAt, until)));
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
