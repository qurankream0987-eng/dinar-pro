/** Jassim Live calls (lib/live-call.ts). Only signed-in accounts can call; flag DINAR_JASSIM_LIVE. */
import { randomUUID } from "node:crypto";
import { Router, type IRouter, type RequestHandler } from "express";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { conversations, db } from "@workspace/db";
import { fastCallsEnabled } from "../ai/fast-call";
import { usageLimitMessage } from "../ai/usage-turn";
import { reserveAiUsage, settleAiUsage } from "../lib/ai-usage";
import { requireAuth } from "../lib/auth";
import { BRIEF_SPOKEN_CHARS, endLiveCall, LIVE_CALL_MODEL, liveCallMinutes, liveServer, startLiveCall } from "../lib/live-call";
import { marketFor } from "../lib/markets";
import { recordVoiceConsent, voiceConsent, VOICE_NOTICE_VERSION } from "../lib/voice-consent";
import { accountMediaLimits, mediaUsageReport, voiceSavingsEnabled } from "../lib/media-usage";
import { currentVoice, MAIN_VOICE, providerVoices, saveVoicePreference, VOICE_KEYS, voiceProfilesEnabled, voiceSample, voiceSettings } from "../lib/voices";

const router: IRouter = Router();
const StartInput = z.object({ conversationId: z.uuid().optional() }).strict();
const REFUSED = {
  OFF: [404, "هذه الميزة غير متاحة"],
  ACCOUNT_LIMIT: [429, "استخدمت مكالماتك المتاحة اليوم. يمكنك المتابعة بالكتابة أو برسالة صوتية."],
  PLAN_LIMIT: [429, "خلصت دقائق المكالمات المتاحة في باقتك الآن. يمكنك المتابعة بالكتابة، وتبقى محادثتك كما هي."],
  DAILY_LIMIT: [429, "المكالمات مشغولة اليوم. يمكنك المتابعة بالكتابة أو برسالة صوتية."],
  UNAVAILABLE: [503, "تعذر بدء المكالمة الآن. حاول بعد قليل."],
} as const;

/** Says only whether calls are offered, so visitors see the button too; a call itself needs an account. */
router.get("/ai/live", (_req, res) => {
  res.set("Cache-Control", "no-store").json({ enabled: Boolean(liveServer()), maxMinutes: liveCallMinutes() });
});

/** The one consent of voice messages, calls and spoken replies (lib/voice-consent.ts). */
router.get("/ai/voice-consent", requireAuth, async (req, res) => {
  res.set("Cache-Control", "no-store").json(await voiceConsent(req.actor!.id));
});
// The version proves which notice was on the screen; an old page must reload before it can agree.
const ConsentInput = z.object({ granted: z.boolean(), version: z.string().max(80) }).strict();
router.put("/ai/voice-consent", requireAuth, async (req, res): Promise<void> => {
  const body = ConsentInput.parse(req.body);
  if (body.granted && body.version !== VOICE_NOTICE_VERSION) {
    res.status(409).json({ error: "تغيّر نص الموافقة. حدّث الصفحة ثم وافق من جديد.", code: "STALE_NOTICE" });
    return;
  }
  await recordVoiceConsent(req.actor!.id, body.granted);
  if (!body.granted) await endLiveCall(req.actor!.id, undefined);
  res.set("Cache-Control", "no-store").json(await voiceConsent(req.actor!.id));
});

/** Voices (lib/voices.ts). Off, these addresses do not exist. */
const voicesOn: RequestHandler = (_req, res, next) => {
  if (voiceProfilesEnabled()) next();
  else res.status(404).json({ error: "هذه الميزة غير متاحة", code: "OFF" });
};
router.get("/ai/voices", requireAuth, voicesOn, async (req, res) => {
  res.set("Cache-Control", "no-store").json(await voiceSettings(req.actor!.id));
});
const VoiceInput = z.union([z.object({ voice: z.enum(VOICE_KEYS) }).strict(), z.object({ auto: z.boolean() }).strict()]);
router.put("/ai/voices", requireAuth, voicesOn, async (req, res) => {
  await saveVoicePreference(req.actor!.id, VoiceInput.parse(req.body));
  res.set("Cache-Control", "no-store").json(await voiceSettings(req.actor!.id));
});
/** Which voice says the answer to what was just heard. It stores nothing. */
const HeardInput = z.object({ text: z.string().min(1).max(2_000) }).strict();
router.post("/ai/voices/next", requireAuth, voicesOn, async (req, res) => {
  const { voice } = await currentVoice(req.actor!.id, HeardInput.parse(req.body).text);
  res.set("Cache-Control", "no-store").json({ voice });
});
router.get("/ai/voices/:key/sample", requireAuth, voicesOn, async (req, res): Promise<void> => {
  const key = z.enum(VOICE_KEYS).safeParse(req.params.key);
  const audio = key.success ? await voiceSample(key.data) : undefined;
  if (!audio) {
    res.status(404).json({ error: "معاينة هذا الصوت غير متاحة الآن.", code: "NO_SAMPLE" });
    return;
  }
  res.set({ "Content-Type": "audio/mpeg", "Cache-Control": "private, max-age=86400" }).send(audio);
});

router.post("/ai/live/calls", requireAuth, async (req, res): Promise<void> => {
  if (!liveServer()) {
    res.status(404).json({ error: REFUSED.OFF[1], code: "OFF" });
    return;
  }
  const { conversationId } = StartInput.parse(req.body);
  if (!(await voiceConsent(req.actor!.id)).granted) {
    res.status(403).json({ error: "المكالمة تحتاج موافقتك على استخدام الصوت أولًا.", code: "VOICE_CONSENT_REQUIRED" });
    return;
  }
  if (conversationId) {
    const [own] = await db.select({ id: conversations.id }).from(conversations)
      .where(and(eq(conversations.id, conversationId), eq(conversations.ownerUserId, req.actor!.id), eq(conversations.kind, "AI")));
    if (!own) {
      res.status(404).json({ error: "المحادثة غير موجودة", code: "NOT_FOUND" });
      return;
    }
  }
  const market = await marketFor(req);
  const limits = voiceSavingsEnabled() ? await accountMediaLimits(req.actor!.id, market, "CALL_SECONDS") : undefined;
  // The plan's voice allowance covers calls too. The call's whole hearing time is recorded up front.
  const reserved = await reserveAiUsage({ owner: { kind: "USER", userId: req.actor!.id, market }, resource: "AUDIO_TRANSCRIPTION", idempotencyKey: `live:${randomUUID()}`, expectedModel: LIVE_CALL_MODEL });
  if (!reserved.ok) {
    res.status(429).json({ error: usageLimitMessage(reserved, undefined, { plansConfigured: false, planHintAlreadyShown: true }), code: reserved.reason });
    return;
  }
  // A voice is a preference: when it cannot be read, the call still starts, with the main voice.
  const voices = voiceProfilesEnabled() ? { start: await currentVoice(req.actor!.id).then(({ voice }) => voice, () => MAIN_VOICE), ids: providerVoices() } : undefined;
  const started = await startLiveCall({ accountId: req.actor!.id, conversationId, market, limits, voices }).catch(async (error) => {
    await settleAiUsage(reserved.reservation.id, { outcome: "PROVIDER_FAILED", providerCalls: 0 }).catch(() => undefined);
    throw error;
  });
  await settleAiUsage(reserved.reservation.id, started.ok
    ? { outcome: "SUCCESS", providerCalls: 1, ...LIVE_CALL_MODEL, calls: [{ kind: "PRIMARY", outcome: "SUCCESS", ...LIVE_CALL_MODEL, audioSeconds: started.maxSeconds }] }
    : { outcome: "PROVIDER_FAILED", providerCalls: 0 });
  if (!started.ok) {
    const [status, error] = REFUSED[started.reason];
    res.status(status).json({ error, code: started.reason });
    return;
  }
  const { ok: _ok, ...call } = started;
  res.set("Cache-Control", "no-store").status(201).json({ ...call, ...(voices ? { voiceProfiles: true } : {}), ...(fastCallsEnabled() ? { quick: true } : {}), ...(voiceSavingsEnabled() ? { spokenChars: BRIEF_SPOKEN_CHARS } : {}) });
});

const EndInput = z.object({ room: z.string().regex(/^jassim-[a-f0-9]{24}$/) }).strict();
router.post("/ai/live/calls/end", requireAuth, async (req, res) => {
  const body = EndInput.parse(req.body);
  await endLiveCall(req.actor!.id, body.room);
  res.status(204).end();
});

/** What the paid extras cost this month, estimated, by account: ids and numbers only. */
router.get("/admin/media-usage", requireAuth, async (req, res): Promise<void> => {
  if (req.actor?.role !== "ADMIN") {
    res.status(403).json({ error: "هذه الصفحة متاحة لإدارة السوق فقط" });
    return;
  }
  res.set("Cache-Control", "no-store").json({ enabled: voiceSavingsEnabled(), ...(await mediaUsageReport()) });
});

export default router;
