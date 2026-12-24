/**
 * The separate consent to voice processing (owner decision 2026-12-24). It is asked once, before the
 * first voice message or call, and kept with its time in the append-only consent ledger. Without it no
 * recording, call or spoken reply reaches a voice provider. A new notice version asks again.
 */
import { randomUUID } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { db, privacyConsentEvents } from "@workspace/db";

export const VOICE_CONSENT = "VOICE_PROCESSING";
/** Change it whenever what the notice says changes (the browser shows the text and sends this back). */
export const VOICE_NOTICE_VERSION = "voice-2026-12-24";

export async function voiceConsent(userId: string): Promise<{ granted: boolean; version: string; at: string | null }> {
  const [last] = await db.select().from(privacyConsentEvents)
    .where(and(eq(privacyConsentEvents.userId, userId), eq(privacyConsentEvents.consentKey, VOICE_CONSENT)))
    .orderBy(desc(privacyConsentEvents.createdAt)).limit(1);
  const granted = last?.granted === true && last.policyVersion === VOICE_NOTICE_VERSION;
  return { granted, version: VOICE_NOTICE_VERSION, at: granted ? last.createdAt.toISOString() : null };
}

export async function recordVoiceConsent(userId: string, granted: boolean): Promise<void> {
  if ((await voiceConsent(userId)).granted === granted) return;
  await db.insert(privacyConsentEvents).values({ id: randomUUID(), userId, consentKey: VOICE_CONSENT, granted, source: "API", policyVersion: VOICE_NOTICE_VERSION });
}
