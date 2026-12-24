/**
 * Voice output (owner decision 2026-12-20): five engines, chosen on the server.
 *  1. BROWSER (default): the device's own speech engine reads the reply; nothing is sent here.
 *  2. GROQ: Orpheus Arabic (Saudi) from the owner's Groq key. The free plan allows ~100 requests a
 *     day for the whole account, so this process stops at DINAR_GROQ_TTS_DAILY_LIMIT (default 90).
 *  3. PIPER: a self-hosted Piper HTTP service (ar_JO "kareem") reached at DINAR_PIPER_TTS_URL,
 *     normally a Railway private address; it costs only that service's CPU.
 *  4. AZURE: Microsoft's Jordanian voices, Taim and Sana (ar-JO). Paid by the character, so the
 *     day's characters are capped (DINAR_AZURE_TTS_DAILY_CHAR_LIMIT, default 16,000: about half a
 *     million a month) and counted in the database across restarts. The answer is a small MP3.
 *  5. ELEVENLABS (owner decision 2026-12-24): a voice from the owner's ElevenLabs account
 *     (DINAR_ELEVEN_VOICE_ID), paid and capped by the character like AZURE
 *     (DINAR_ELEVEN_DAILY_CHAR_LIMIT, default 2,000) and by the month (DINAR_ELEVEN_MONTHLY_CHAR_LIMIT,
 *     default 60,000: the Starter plan's 30,000 credits at half a credit a character; a warning is
 *     logged from 80%). Calls speak from the voice service and are not in this count. ElevenLabs
 *     may keep the text, so it reads only for accounts that gave the voice consent (voice-consent.ts).
 *     DINAR_ELEVEN_ZERO_RETENTION=true, once ElevenLabs grants it, asks it to keep nothing.
 * Only Arabic text is synthesized; anything else stays with the browser. Text is never logged.
 */
import OpenAI from "openai";
import { type DailyAllowance, databaseAllowance, monthUsed, SPEECH_USAGE } from "./daily-allowance";
import { logger } from "./logger";

export type SpeechEngine = "BROWSER" | "GROQ" | "PIPER" | "AZURE" | "ELEVENLABS";

export const GROQ_TTS_MODEL = "canopylabs/orpheus-arabic-saudi";
export const GROQ_TTS_VOICES = ["abdullah", "fahad", "sultan", "lulwa", "noura", "aisha"] as const;
/** Orpheus accepts at most 200 characters per request. */
export const GROQ_TTS_MAX_CHARS = 200;
export const PIPER_TTS_MAX_CHARS = 600;
export const AZURE_TTS_MAX_CHARS = 600;
export const ELEVEN_TTS_MAX_CHARS = 600;
/** The fast model: half the price per character of the others, and it is told the text is Arabic. */
export const ELEVEN_TTS_MODEL = "eleven_flash_v2_5";
/** «Bilal A», the owner's choice for Jassim everywhere; the voice service keeps the same default. */
export const ELEVEN_DEFAULT_VOICE = "jN2L0WufWIAXnexEWTfh";
export const AZURE_TTS_VOICES = { TAIM: "ar-JO-TaimNeural", SANA: "ar-JO-SanaNeural" } as const;
export const PIPER_DEFAULT_VOICE = "ar_JO-kareem-medium";

const ARABIC = /[\u0600-\u06FF]/u;

export function piperUrl(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env.DINAR_PIPER_TTS_URL?.trim();
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.search || url.hash) return undefined;
    const host = url.hostname.toLowerCase();
    const privateRailway = host.endsWith(".railway.internal");
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(host) && env.NODE_ENV === "development";
    if (url.protocol === "https:" || (url.protocol === "http:" && (privateRailway || loopback))) return url.toString().replace(/\/$/, "");
  } catch {
    // Not a URL: Piper is simply not configured.
  }
  return undefined;
}

export function groqVoice(env: NodeJS.ProcessEnv = process.env): (typeof GROQ_TTS_VOICES)[number] {
  const voice = env.DINAR_GROQ_TTS_VOICE?.trim().toLowerCase();
  return (GROQ_TTS_VOICES as readonly string[]).includes(voice ?? "") ? (voice as (typeof GROQ_TTS_VOICES)[number]) : "abdullah";
}

export function azureVoice(env: NodeJS.ProcessEnv = process.env): string {
  return env.DINAR_AZURE_TTS_VOICE?.trim().toUpperCase() === "SANA" ? AZURE_TTS_VOICES.SANA : AZURE_TTS_VOICES.TAIM;
}

/** Azure's address for the resource's region; undefined without a key and a plain region name. */
export function azureSpeech(env: NodeJS.ProcessEnv = process.env): { url: string; key: string } | undefined {
  const key = env.DINAR_AZURE_SPEECH_KEY?.trim();
  const region = env.DINAR_AZURE_SPEECH_REGION?.trim().toLowerCase() ?? "";
  return key && /^[a-z0-9]{3,30}$/.test(region) ? { url: `https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, key } : undefined;
}

/** Zero Retention is for ElevenLabs Enterprise accounts, which refuses the request from any other. */
export function elevenZeroRetention(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DINAR_ELEVEN_ZERO_RETENTION?.trim().toLowerCase() === "true";
}

/** The one voice of read-aloud and calls; undefined when the setting is not a plain voice id. */
export function elevenVoice(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const voice = env.DINAR_ELEVEN_VOICE_ID?.trim() || ELEVEN_DEFAULT_VOICE;
  return /^[A-Za-z0-9]{10,40}$/.test(voice) ? voice : undefined;
}

/** The account's key and voice; undefined without a key and a usable voice. */
export function elevenSpeech(env: NodeJS.ProcessEnv = process.env): { key: string; voiceId: string; model: string } | undefined {
  const key = env.ELEVEN_API_KEY?.trim();
  const voiceId = elevenVoice(env);
  const model = env.DINAR_ELEVEN_MODEL?.trim() || ELEVEN_TTS_MODEL;
  return key && voiceId && /^[a-z0-9_]{3,40}$/.test(model) ? { key, voiceId, model } : undefined;
}

/** The configured engine, or BROWSER when the chosen one has no key or address here. */
export function speechEngine(env: NodeJS.ProcessEnv = process.env): SpeechEngine {
  const chosen = env.DINAR_TTS_ENGINE?.trim().toUpperCase();
  if (chosen === "GROQ" && env.GROQ_API_KEY) return "GROQ";
  if (chosen === "PIPER" && piperUrl(env)) return "PIPER";
  if (chosen === "AZURE" && azureSpeech(env)) return "AZURE";
  if (chosen === "ELEVENLABS" && elevenSpeech(env)) return "ELEVENLABS";
  return "BROWSER";
}

export function speechMaxChars(engine: SpeechEngine): number {
  return engine === "GROQ" ? GROQ_TTS_MAX_CHARS : engine === "PIPER" ? PIPER_TTS_MAX_CHARS : engine === "AZURE" ? AZURE_TTS_MAX_CHARS : engine === "ELEVENLABS" ? ELEVEN_TTS_MAX_CHARS : 0;
}

/** Per-process daily counters (UTC day): the Groq account cap and a per-account fairness cap. */
export function createDailyCounter(now: () => Date = () => new Date()) {
  let day = "";
  const counts = new Map<string, number>();
  return {
    take(key: string, limit: number): boolean {
      const today = now().toISOString().slice(0, 10);
      if (today !== day) {
        day = today;
        counts.clear();
      }
      const used = counts.get(key) ?? 0;
      if (used >= limit) return false;
      counts.set(key, used + 1);
      return true;
    },
  };
}
const counter = createDailyCounter();

const limit = (value: string | undefined, fallback: number, max: number) => {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= max ? parsed : fallback;
};

export type SpeechResult =
  | { ok: true; engine: Exclude<SpeechEngine, "BROWSER">; audio: Buffer; contentType: "audio/wav" | "audio/mpeg" }
  | { ok: false; reason: "BROWSER_ONLY" | "NOT_ARABIC" | "TOO_LONG" | "DAILY_LIMIT" | "BLOCKED" | "UNAVAILABLE" };

type Deps = { fetchImpl?: typeof fetch; groq?: Pick<OpenAI, "audio">; counter?: ReturnType<typeof createDailyCounter>; month?: typeof monthUsed; allowance?: DailyAllowance };

async function viaPiper(text: string, env: NodeJS.ProcessEnv, fetchImpl: typeof fetch): Promise<Buffer | undefined> {
  const base = piperUrl(env);
  if (!base) return undefined;
  const voice = env.DINAR_PIPER_VOICE?.trim() || PIPER_DEFAULT_VOICE;
  const response = await fetchImpl(`${base}/synthesize`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, ...(/^[A-Za-z0-9_-]{1,64}$/.test(voice) ? { voice } : {}) }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) return undefined;
  const audio = Buffer.from(await response.arrayBuffer());
  return audio.length > 44 && audio.length <= 8 * 1024 * 1024 ? audio : undefined;
}

const xml = (text: string) =>
  text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, " ").replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);

async function viaAzure(text: string, env: NodeJS.ProcessEnv, fetchImpl: typeof fetch): Promise<Buffer | undefined> {
  const azure = azureSpeech(env);
  if (!azure) return undefined;
  const response = await fetchImpl(azure.url, {
    method: "POST",
    headers: {
      "Ocp-Apim-Subscription-Key": azure.key,
      "Content-Type": "application/ssml+xml",
      "X-Microsoft-OutputFormat": "audio-24khz-48kbitrate-mono-mp3",
      "User-Agent": "speech-client",
    },
    body: `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xml:lang="ar-JO"><voice name="${azureVoice(env)}">${xml(text)}</voice></speak>`,
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  const audio = Buffer.from(await response.arrayBuffer());
  return audio.length > 0 && audio.length <= 8 * 1024 * 1024 ? audio : undefined;
}

async function viaEleven(text: string, env: NodeJS.ProcessEnv, fetchImpl: typeof fetch, voiceId?: string): Promise<Buffer | undefined> {
  const eleven = elevenSpeech(env);
  if (!eleven) return undefined;
  const response = await fetchImpl(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId ?? eleven.voiceId}?output_format=mp3_24000_48${elevenZeroRetention(env) ? "&enable_logging=false" : ""}`, {
    method: "POST",
    headers: { "xi-api-key": eleven.key, "Content-Type": "application/json" },
    body: JSON.stringify({ text, model_id: eleven.model, language_code: "ar" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return undefined;
  }
  const audio = Buffer.from(await response.arrayBuffer());
  return audio.length > 0 && audio.length <= 8 * 1024 * 1024 ? audio : undefined;
}

/** The plan's month, this request already counted. An unreadable count buys nothing. */
async function withinElevenMonth(env: NodeJS.ProcessEnv, month: typeof monthUsed): Promise<boolean> {
  const cap = limit(env.DINAR_ELEVEN_MONTHLY_CHAR_LIMIT, 60_000, 100_000_000);
  const used = await month(SPEECH_USAGE, "ELEVENLABS").catch(() => Infinity);
  if (used >= cap * 0.8) logger.warn({ event: "eleven_month_near_limit", used: Number.isFinite(used) ? used : null, cap }, "ElevenLabs characters near the month's limit");
  return used <= cap;
}

/**
 * Synthesizes one Arabic segment. AZURE and ELEVENLABS fall back to PIPER in the same way as GROQ. GROQ falls back to PIPER (when configured) at its daily limit or
 * on a provider error; when neither can answer the caller tells the browser to read it instead.
 */
export async function synthesizeSpeech(input: { text: string; accountId: string; /** The account gave the voice consent; ElevenLabs needs it. */ consented?: boolean; /** DINAR_VOICE_PROFILES: the account's voice, then the one that reads if it is refused. */ voices?: readonly string[] }, env: NodeJS.ProcessEnv = process.env, deps: Deps = {}): Promise<SpeechResult> {
  const engine = speechEngine(env);
  if (engine === "BROWSER" || (engine === "ELEVENLABS" && input.consented !== true)) return { ok: false, reason: "BROWSER_ONLY" };
  const text = input.text.trim();
  if (!ARABIC.test(text)) return { ok: false, reason: "NOT_ARABIC" };
  if (text.length > speechMaxChars(engine)) return { ok: false, reason: "TOO_LONG" };
  if (env.BDINAR_BLOCK_MODEL_CALLS === "1") return { ok: false, reason: "BLOCKED" };
  const counts = deps.counter ?? counter;
  if (!counts.take(`account:${input.accountId}`, limit(env.DINAR_TTS_PER_ACCOUNT_DAILY_LIMIT, 60, 10_000))) return { ok: false, reason: "DAILY_LIMIT" };
  const fetchImpl = deps.fetchImpl ?? fetch;
  if (engine === "GROQ") {
    if (counts.take("groq", limit(env.DINAR_GROQ_TTS_DAILY_LIMIT, 90, 100_000))) {
      try {
        const client = deps.groq ?? new OpenAI({ apiKey: env.GROQ_API_KEY!, baseURL: "https://api.groq.com/openai/v1" });
        const response = await client.audio.speech.create(
          { model: GROQ_TTS_MODEL, voice: groqVoice(env) as never, input: text, response_format: "wav" },
          { timeout: 10_000, maxRetries: 0 },
        );
        const audio = Buffer.from(await response.arrayBuffer());
        if (audio.length > 44) return { ok: true, engine: "GROQ", audio, contentType: "audio/wav" };
      } catch {
        // Falls through to Piper, then to the browser.
      }
    }
    if (text.length <= PIPER_TTS_MAX_CHARS) {
      const audio = await viaPiper(text, env, fetchImpl).catch(() => undefined);
      if (audio) return { ok: true, engine: "PIPER", audio, contentType: "audio/wav" };
    }
    return { ok: false, reason: "UNAVAILABLE" };
  }
  if (engine === "AZURE" || engine === "ELEVENLABS") {
    const cap = engine === "AZURE" ? limit(env.DINAR_AZURE_TTS_DAILY_CHAR_LIMIT, 16_000, 10_000_000) : limit(env.DINAR_ELEVEN_DAILY_CHAR_LIMIT, 2_000, 10_000_000);
    // Paid by the character: when the day's count cannot be read, nothing is bought.
    const allowed = await (deps.allowance ?? databaseAllowance)(SPEECH_USAGE, engine, text.length, cap).catch(() => false);
    const within = allowed && (engine === "AZURE" || (await withinElevenMonth(env, deps.month ?? monthUsed)));
    const started = Date.now();
    let spoken: Buffer | undefined;
    if (within && engine === "AZURE") spoken = await viaAzure(text, env, fetchImpl).catch(() => undefined);
    // A refused voice buys nothing, so the main voice may read in its place.
    else if (within) for (const voiceId of new Set(input.voices?.length ? input.voices : [undefined])) spoken ??= await viaEleven(text, env, fetchImpl, voiceId).catch(() => undefined);
    // Counts and times only, never the text.
    if (within) logger.info({ event: "speech_bought", engine, characters: text.length, ms: Date.now() - started, ok: Boolean(spoken) }, "speech bought");
    if (spoken) return { ok: true, engine, audio: spoken, contentType: "audio/mpeg" };
  }
  const audio = await viaPiper(text, env, fetchImpl).catch(() => undefined);
  return audio ? { ok: true, engine: "PIPER", audio, contentType: "audio/wav" } : { ok: false, reason: "UNAVAILABLE" };
}

/** Splits a reply into segments of at most `max` characters at sentence, then word, boundaries. */
export function speechSegments(text: string, max: number): string[] {
  const out: string[] = [];
  for (const sentence of text.replace(/\s+/gu, " ").trim().split(/(?<=[.!؟?،:\n])\s+/u)) {
    let rest = sentence;
    while (rest.length > max) {
      const cut = rest.lastIndexOf(" ", max);
      const at = cut > max / 2 ? cut : max;
      out.push(rest.slice(0, at).trim());
      rest = rest.slice(at).trim();
    }
    if (!rest) continue;
    const last = out.at(-1);
    if (last !== undefined && last.length + 1 + rest.length <= max) out[out.length - 1] = `${last} ${rest}`;
    else out.push(rest);
  }
  return out.filter(Boolean);
}
