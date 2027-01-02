/**
 * Jassim Ads — the viewer's per-placement switch, stored on the account.
 *
 * One row per viewer and placement. An absent row means shown, so a new placement is shown until
 * the viewer turns it off. The store never touches a campaign, a budget or another viewer.
 */
import { and, eq } from "drizzle-orm";
import { adPlacementPreferences, db } from "@workspace/db";
import { hasPaidPlan } from "./business.ts";
import {
  ALL_ADS,
  adPreferencesFromRows,
  preferenceCard,
  setAdPreference,
  type AdPreferences,
} from "./ads/ad-preferences.ts";

export async function readAdPreferences(userId: string): Promise<AdPreferences> {
  const rows = await db
    .select({ placement: adPlacementPreferences.placement, visible: adPlacementPreferences.visible })
    .from(adPlacementPreferences)
    .where(eq(adPlacementPreferences.userId, userId));
  return adPreferencesFromRows(rows);
}

/** Writes one choice and returns the whole set, so the card and the chat read the same state. */
export async function setAdPreferenceFor(userId: string, placement: string, visible: boolean): Promise<AdPreferences> {
  const current = await readAdPreferences(userId);
  const next = setAdPreference(current, placement, visible);
  if (next === current) return current;
  await db
    .insert(adPlacementPreferences)
    .values({ userId, placement, visible, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [adPlacementPreferences.userId, adPlacementPreferences.placement],
      set: { visible, updatedAt: new Date() },
    });
  return next;
}

/** The subscriber's one switch. The caller has checked that a paid plan is live. */
export async function setAllAdsFor(userId: string, visible: boolean): Promise<void> {
  await db
    .insert(adPlacementPreferences)
    .values({ userId, placement: ALL_ADS, visible, updatedAt: new Date() })
    .onConflictDoUpdate({
      target: [adPlacementPreferences.userId, adPlacementPreferences.placement],
      set: { visible, updatedAt: new Date() },
    });
}

/** The settings card for this account now: the kinds, and the one switch while a paid plan is live. */
export async function preferenceCardFor(userId: string, marketId: string) {
  const [prefs, subscriber, visible] = await Promise.all([readAdPreferences(userId), hasPaidPlan(userId, marketId), placementAllowedForViewer(userId, ALL_ADS)]);
  return preferenceCard(prefs, subscriber ? { visible } : undefined);
}

/**
 * Whether this viewer allows this placement. Read before any campaign is chosen: a paid campaign
 * never overrides the viewer's own switch.
 */
export async function placementAllowedForViewer(userId: string | undefined, placement: string): Promise<boolean> {
  if (!userId) return true; // a signed-out visitor has no stored choice; the market rules still apply
  const [row] = await db
    .select({ visible: adPlacementPreferences.visible })
    .from(adPlacementPreferences)
    .where(and(eq(adPlacementPreferences.userId, userId), eq(adPlacementPreferences.placement, placement)));
  if (!row) return true;
  return row.visible === true;
}
