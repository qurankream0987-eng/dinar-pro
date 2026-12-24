/**
 * Jassim's voices, in one place (owner decision 2026-12-24; DINAR_VOICE_PROFILES=true, off by default).
 * Everything else names a voice by its key; only this list knows a provider's own id, so another
 * provider is another entry here. A voice changes how an answer sounds, never who answers it.
 */
import { and, desc, eq, gte } from "drizzle-orm";
import { accountVoicePreferences, conversations, db, messages } from "@workspace/db";
import { dialectOf, normalizeSpeech, type DialectReading } from "./spoken-dialect";

export const VOICES = [
  { key: "JASSIM_MAIN", name: "Jassim Main", dialect: "AMMANI", dialectLabel: "عمّاني", provider: "ELEVENLABS", providerVoiceId: "0LJYSB76Qjg4ZYdLRV2l" },
  { key: "JASSIM", name: "Jassim", dialect: "AMMANI", dialectLabel: "عمّاني", provider: "ELEVENLABS", providerVoiceId: "KxHuNlhf5ptGlATRIdqZ" },
  { key: "JASSIM_1", name: "Jassim1", dialect: "AMMANI", dialectLabel: "عمّاني", provider: "ELEVENLABS", providerVoiceId: "OrB9UEK4g3g0QkjwNAH5" },
  { key: "ZARKA", name: "Zarka", dialect: "ZARQAWI", dialectLabel: "زرقاوي", provider: "ELEVENLABS", providerVoiceId: "tglHiMC7CBbjFOm4pnhe" },
] as const;
export type VoiceKey = (typeof VOICES)[number]["key"];
export const VOICE_KEYS = VOICES.map((voice) => voice.key) as [VoiceKey, ...VoiceKey[]];
/** The first voice: the default, and the one that speaks when another is refused. */
export const MAIN_VOICE: VoiceKey = VOICES[0].key;

export const voiceProfilesEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_VOICE_PROFILES?.trim().toLowerCase() === "true";
export const voiceProfile = (key: VoiceKey) => VOICES.find((voice) => voice.key === key)!;
/** What the voice service may speak with, the main voice first. */
export const providerVoices = (provider: (typeof VOICES)[number]["provider"] = "ELEVENLABS"): Record<string, string> =>
  Object.fromEntries(VOICES.filter((voice) => voice.provider === provider).map((voice) => [voice.key, voice.providerVoiceId]));

/** `voice`: the account's own voice. `auto`: it may give way to the voice of the dialect being spoken. */
export type VoicePreference = { voice: VoiceKey; auto: boolean };
export const DEFAULT_PREFERENCE: VoicePreference = { voice: MAIN_VOICE, auto: true };

export async function voicePreference(userId: string): Promise<VoicePreference> {
  const [row] = await db.select().from(accountVoicePreferences).where(eq(accountVoicePreferences.userId, userId));
  const known = VOICES.find((voice) => voice.key === row?.voice);
  return row ? { voice: known?.key ?? MAIN_VOICE, auto: row.autoAdapt } : DEFAULT_PREFERENCE;
}

export type VoiceChange = { voice: VoiceKey } | { auto: boolean };
/** A chosen voice stays until the user changes it, so choosing one turns adapting off. */
export function changedPreference(now: VoicePreference, change: VoiceChange): VoicePreference {
  if ("voice" in change) return { voice: change.voice, auto: false };
  // Adapting starts from an Ammani voice; Zarka is what it adapts to.
  return { voice: change.auto && voiceProfile(now.voice).dialect === "ZARQAWI" ? MAIN_VOICE : now.voice, auto: change.auto };
}

export async function saveVoicePreference(userId: string, change: VoiceChange): Promise<VoicePreference> {
  return db.transaction(async (tx) => {
    // The first save of an account has no row to lock: it is made, then read under the lock.
    await tx.insert(accountVoicePreferences).values({ userId, voice: DEFAULT_PREFERENCE.voice, autoAdapt: DEFAULT_PREFERENCE.auto }).onConflictDoNothing();
    const [row] = await tx.select().from(accountVoicePreferences).where(eq(accountVoicePreferences.userId, userId)).for("update");
    const next = changedPreference({ voice: VOICES.find((voice) => voice.key === row!.voice)?.key ?? MAIN_VOICE, auto: row!.autoAdapt }, change);
    await tx.update(accountVoicePreferences).set({ voice: next.voice, autoAdapt: next.auto, updatedAt: new Date() }).where(eq(accountVoicePreferences.userId, userId));
    return next;
  });
}

export type VoiceCommand = { kind: "CHANGE"; change: VoiceChange } | { kind: "SETTINGS" };
const ADDRESS = /^(?:(?:يا|لو سمحت|من فضلك|طيب|خلص|جاسم|اسمع)\s+)+/u;
const COURTESY = /(?:\s+(?:يا|جاسم|لو سمحت|من فضلك|معي|معاي|معنا|هلا|هسا|هسه|الان|بليز))+$/u;
const SPEAK = "(?:احكي|احك|تحكي|احكيلي|تكلم|اتكلم|تتكلم|حاكيني|كلمني|خليك|رد|غير صوتك|غير الصوت|حول صوتك|حول الصوت)";
const TO = "(?:\\s+(?:معي|معاي|لي|علي))*\\s+(?:(?:ب|بال|ال|ل|لل)?(?:لهجه|لهجتك|صوت|صوتك)\\s+)?(?:ب|بال|ال|ل|لل)?";
const WANT = "(?:بدي|بدنا|اريد|ابي|ابغي|حاب|ممكن)\\s+(?:(?:اسمع|تحكي|احكي)\\s+)?";
const ZARQAWI = "(?:زرقاوي|زرقاويه|زرقا|زرقاء|zarka|zarqa)";
const MAIN = "(?:اساسي|اصلي|افتراضي|اول|عماني|عادي|jassim main)";
const RULES: ReadonlyArray<readonly [RegExp, VoiceCommand]> = [
  [new RegExp(`^(?:لا|ما|بلاش|بطل)\\s+${SPEAK}${TO}${ZARQAWI}$`, "u"), { kind: "CHANGE", change: { voice: MAIN_VOICE } }],
  [new RegExp(`^(?:${SPEAK}${TO}|${WANT}(?:ال)?(?:صوت|لهجه)\\s+(?:ال)?)${ZARQAWI}$`, "u"), { kind: "CHANGE", change: { voice: "ZARKA" } }],
  [new RegExp(`^(?:ارجع|رجع|رجعلي|عود)(?:\\s+لي)?\\s+(?:(?:ل|لل|ال)?(?:صوت|صوتك|لهجه)\\s+)(?:ال)?${MAIN}$`, "u"), { kind: "CHANGE", change: { voice: MAIN_VOICE } }],
  [new RegExp(`^(?:${SPEAK}${TO}|${WANT}(?:ال)?(?:صوت|لهجه)\\s+(?:ال)?)${MAIN}$`, "u"), { kind: "CHANGE", change: { voice: MAIN_VOICE } }],
  [/^(?:شغل|فعل|رجع|ارجع)\s+(?:ال)?(?:تكيف|تكييف)(?:\s+(?:ال)?(?:تلقائي|صوت))*$|^(?:كيف|غير|بدل)\s+صوتك\s+(?:مع|حسب|علي)\s+لهجتي$/u, { kind: "CHANGE", change: { auto: true } }],
  [/^(?:اوقف|وقف|الغ|الغي|عطل)\s+(?:ال)?(?:تكيف|تكييف|تغيير)(?:\s+(?:ال)?(?:تلقائي|صوت))*$|^لا\s+(?:تغير|تبدل)\s+(?:صوتك|الصوت)$/u, { kind: "CHANGE", change: { auto: false } }],
  [/^(?:افتح\s+|اعرض\s+|ورجيني\s+|وين\s+)?(?:اعدادات|خيارات)\s+(?:ال)?صوت(?:ك)?$|^(?:غير|بدل|اختار|اختر)\s+(?:لي\s+)?(?:صوتك|الصوت|صوت\s+جاسم)$|^(?:شو|ما|ايش)\s+(?:هي\s+)?(?:اصواتك|الاصوات)(?:\s+(?:ال)?(?:متاحه|موجوده))?$/u, { kind: "SETTINGS" }],
];
/** A request about the voice itself; the whole message must be that request. */
export function voiceCommand(message: string): VoiceCommand | undefined {
  if (message.length > 80) return undefined;
  const said = normalizeSpeech(message).replace(/[^\p{L}\p{N}\s]+/gu, " ").replace(/\s+/gu, " ").trim();
  const bare = said.replace(ADDRESS, "").replace(COURTESY, "").trim();
  return RULES.find(([rule]) => rule.test(bare))?.[1];
}

/** The voice of the next words, from the user's choice, then from how they speak. */
export function chooseVoice(preference: VoicePreference, said: readonly string[]): { voice: VoiceKey; heard: DialectReading } {
  const heard = dialectOf(said);
  return { voice: preference.auto && heard.dialect === "ZARQAWI" ? "ZARKA" : preference.voice, heard };
}

const RECENT_MESSAGES = 12;
const RECENT_MS = 24 * 60 * 60 * 1000;
/**
 * The voice for this account now. `text` is what was just said, which may not be saved yet. How the
 * user speaks is read again each time from their own recent messages; the reading is never stored.
 */
export async function currentVoice(userId: string, text?: string, now = new Date()): Promise<{ voice: VoiceKey; preference: VoicePreference }> {
  const command = text ? voiceCommand(text) : undefined;
  let preference = await voicePreference(userId);
  if (command?.kind === "CHANGE") preference = changedPreference(preference, command.change);
  if (!preference.auto) return { voice: preference.voice, preference };
  const rows = await db.select({ body: messages.body }).from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(and(eq(conversations.ownerUserId, userId), eq(conversations.kind, "AI"), eq(messages.senderId, userId), eq(messages.actor, "USER"), gte(messages.createdAt, new Date(now.getTime() - RECENT_MS))))
    .orderBy(desc(messages.createdAt)).limit(RECENT_MESSAGES);
  const said = rows.map((row) => row.body).reverse();
  if (text && said.at(-1)?.trim() !== text.trim()) said.push(text);
  return { voice: chooseVoice(preference, said).voice, preference };
}

/** What the settings card shows. `preview`: a sample can be played here. */
export async function voiceSettings(userId: string, env: NodeJS.ProcessEnv = process.env) {
  const { voice, preference } = await currentVoice(userId);
  return {
    voices: VOICES.map(({ key, name, dialectLabel }) => ({ key, name, dialectLabel, main: key === MAIN_VOICE })),
    selected: preference.voice,
    auto: preference.auto,
    current: voice,
    preview: Boolean(env.ELEVEN_API_KEY?.trim()) && env.BDINAR_BLOCK_MODEL_CALLS !== "1",
  };
}

const samples = new Map<VoiceKey, Buffer>();
const MAX_SAMPLE = 2 * 1024 * 1024;
/** The provider's own ready-made sample of a voice: nothing is synthesized, so it spends no characters. */
export async function voiceSample(key: VoiceKey, env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = fetch): Promise<Buffer | undefined> {
  const kept = samples.get(key);
  if (kept) return kept;
  const apiKey = env.ELEVEN_API_KEY?.trim();
  if (!apiKey || env.BDINAR_BLOCK_MODEL_CALLS === "1") return undefined;
  try {
    const about = await fetchImpl(`https://api.elevenlabs.io/v1/voices/${voiceProfile(key).providerVoiceId}`, { headers: { "xi-api-key": apiKey }, redirect: "error", signal: AbortSignal.timeout(8_000) });
    if (!about.ok) return undefined;
    const address = new URL(String(((await about.json()) as { preview_url?: unknown }).preview_url));
    const known = address.hostname === "storage.googleapis.com" || address.hostname.endsWith(".elevenlabs.io");
    if (address.protocol !== "https:" || !known || address.username || address.port) return undefined;
    const clip = await fetchImpl(address, { redirect: "error", signal: AbortSignal.timeout(8_000) });
    if (!clip.ok || Number(clip.headers.get("content-length") ?? 0) > MAX_SAMPLE) return undefined;
    const audio = Buffer.from(await clip.arrayBuffer());
    if (!audio.length || audio.length > MAX_SAMPLE) return undefined;
    samples.set(key, audio);
    return audio;
  } catch {
    return undefined;
  }
}

