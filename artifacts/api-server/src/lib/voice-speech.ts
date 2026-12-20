/**
 * Voice output (owner decision 2026-12-20): three levels, chosen on the server.
 *  1. BROWSER (default): the device's own speech engine reads the reply; nothing is sent here.
 *  2. GROQ: Orpheus Arabic (Saudi) from the owner's Groq key. The free plan allows ~100 requests a
 *     day for the whole account, so this process stops at DINAR_GROQ_TTS_DAILY_LIMIT (default 90).
 *  3. PIPER: a self-hosted Piper HTTP service (ar_JO "kareem") reached at DINAR_PIPER_TTS_URL,
 *     normally a Railway private address; it costs only that service's CPU.
 * Only Arabic text is synthesized; anything else stays with the browser. Text is never logged.
 */
import OpenAI from "openai";

export type SpeechEngine = "BROWSER" | "GROQ" | "PIPER";

export const GROQ_TTS_MODEL = "canopylabs/orpheus-arabic-saudi";
export const GROQ_TTS_VOICES = ["abdullah", "fahad", "sultan", "lulwa", "noura", "aisha"] as const;
/** Orpheus accepts at most 200 characters per request. */
export const GROQ_TTS_MAX_CHARS = 200;
export const PIPER_TTS_MAX_CHARS = 600;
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

/** The configured engine, or BROWSER when the chosen one has no key or address here. */
export function speechEngine(env: NodeJS.ProcessEnv = process.env): SpeechEngine {
  const chosen = env.DINAR_TTS_ENGINE?.trim().toUpperCase();
  if (chosen === "GROQ" && env.GROQ_API_KEY) return "GROQ";
  if (chosen === "PIPER" && piperUrl(env)) return "PIPER";
  return "BROWSER";
}

export function speechMaxChars(engine: SpeechEngine): number {
  return engine === "GROQ" ? GROQ_TTS_MAX_CHARS : engine === "PIPER" ? PIPER_TTS_MAX_CHARS : 0;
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
  | { ok: true; engine: "GROQ" | "PIPER"; audio: Buffer; contentType: "audio/wav" }
  | { ok: false; reason: "BROWSER_ONLY" | "NOT_ARABIC" | "TOO_LONG" | "DAILY_LIMIT" | "BLOCKED" | "UNAVAILABLE" };

type Deps = { fetchImpl?: typeof fetch; groq?: Pick<OpenAI, "audio">; counter?: ReturnType<typeof createDailyCounter> };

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

/**
 * Synthesizes one Arabic segment. GROQ falls back to PIPER (when configured) at its daily limit or
 * on a provider error; when neither can answer the caller tells the browser to read it instead.
 */
export async function synthesizeSpeech(input: { text: string; accountId: string }, env: NodeJS.ProcessEnv = process.env, deps: Deps = {}): Promise<SpeechResult> {
  const engine = speechEngine(env);
  if (engine === "BROWSER") return { ok: false, reason: "BROWSER_ONLY" };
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
