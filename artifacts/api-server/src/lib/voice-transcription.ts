/**
 * Hearing a recorded voice message. Groq (Whisper) is the default; DINAR_STT_ENGINE=DEEPGRAM with a
 * DEEPGRAM_API_KEY sends it to Nova-3 in the market's own dialect, with the market's everyday words
 * and the names of what is on sale as key terms. When Deepgram fails and Groq has a key, Groq answers.
 * Audio, transcripts and key terms are never logged.
 */
import { and, desc, eq, sql } from "drizzle-orm";
import { db, offers } from "@workspace/db";
import { AIProviderError, transcribeVoiceRecording, VOICE_TRANSCRIPTION_MODEL } from "../ai/model-gateway";
import type { AiCallRecord } from "./ai-spend";
import { dialectWords, voiceVocabulary } from "./voice-dialect";

export const DEEPGRAM_TRANSCRIPTION_MODEL = { provider: "DEEPGRAM", model: "nova-3" } as const;
export type TranscriptionModel = { provider: string; model: string };

/** Countries whose Arabic Nova-3 knows by its own code; any other market is heard as general Arabic. */
const DIALECTS = new Set(["AE", "SA", "QA", "KW", "SY", "LB", "PS", "JO", "EG", "SD", "TD", "MA", "DZ", "TN", "IQ", "IR"]);
export const deepgramLanguage = (countryCode: string) => {
  const country = countryCode.toUpperCase();
  return DIALECTS.has(country) ? `ar-${country}` : "ar";
};

const blocked = (env: NodeJS.ProcessEnv) => env.BDINAR_BLOCK_MODEL_CALLS === "1";
export const deepgramEnabled = (env: NodeJS.ProcessEnv = process.env) =>
  env.DINAR_STT_ENGINE?.trim().toUpperCase() === "DEEPGRAM" && Boolean(env.DEEPGRAM_API_KEY?.trim());

/** The models a recording may reach, first choice first. */
export function transcriptionModels(env: NodeJS.ProcessEnv = process.env): TranscriptionModel[] {
  if (!deepgramEnabled(env)) return [VOICE_TRANSCRIPTION_MODEL];
  return env.GROQ_API_KEY ? [DEEPGRAM_TRANSCRIPTION_MODEL, VOICE_TRANSCRIPTION_MODEL] : [DEEPGRAM_TRANSCRIPTION_MODEL];
}

// Deepgram refuses a request over 500 key-term tokens; these bounds stay well under it in Arabic.
const MAX_TERMS = 70;
const MAX_TERM_CHARS = 700;
/** The dialect's words first, then product names, without repeats and within Deepgram's limit. */
export function keyterms(words: readonly string[], titles: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let chars = 0;
  for (const raw of [...words, ...titles.map((title) => title.split(/\s+/u).slice(0, 4).join(" "))]) {
    const term = raw.normalize("NFKC").replace(/[^\p{L}\p{N}\s.-]+/gu, " ").replace(/\s+/gu, " ").trim();
    if (term.length < 2 || term.length > 40 || seen.has(term) || chars + term.length > MAX_TERM_CHARS) continue;
    seen.add(term);
    out.push(term);
    chars += term.length;
    if (out.length === MAX_TERMS) break;
  }
  return out;
}

const TITLES_TTL_MS = 10 * 60_000;
const titleCache = new Map<string, { at: number; titles: string[] }>();
/** Names of the market's newest published listings (already public); an unreadable list is just empty. */
export async function marketTitles(marketId: string, now = Date.now()): Promise<string[]> {
  const cached = titleCache.get(marketId);
  if (cached && now - cached.at < TITLES_TTL_MS) return cached.titles;
  const titles = await db
    .select({ title: sql<string | null>`${offers.data}->>'title'` })
    .from(offers)
    .where(and(eq(offers.marketId, marketId), eq(offers.status, "PUBLISHED")))
    .orderBy(desc(offers.createdAt))
    .limit(60)
    .then((rows) => rows.flatMap((row) => (row.title ? [row.title] : [])))
    .catch(() => cached?.titles ?? []);
  titleCache.set(marketId, { at: now, titles });
  return titles;
}

async function viaDeepgram(audio: Buffer, mimeType: string, language: string, terms: readonly string[], env: NodeJS.ProcessEnv, fetchImpl: typeof fetch): Promise<{ text: string; durationSeconds?: number }> {
  const { model } = DEEPGRAM_TRANSCRIPTION_MODEL;
  // mip_opt_out: the recording is not kept to improve Deepgram's models.
  const query = new URLSearchParams({ model, language, smart_format: "true", mip_opt_out: "true" });
  for (const term of terms) query.append("keyterm", term);
  const response = await fetchImpl(`https://api.deepgram.com/v1/listen?${query}`, {
    method: "POST",
    headers: { Authorization: `Token ${env.DEEPGRAM_API_KEY!.trim()}`, "Content-Type": mimeType },
    body: new Uint8Array(audio),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`deepgram ${response.status}`);
  }
  const body = (await response.json()) as { metadata?: { duration?: unknown }; results?: { channels?: { alternatives?: { transcript?: unknown }[] }[] } };
  const transcript = body.results?.channels?.[0]?.alternatives?.[0]?.transcript;
  if (typeof transcript !== "string") throw new Error("deepgram answer");
  const duration = body.metadata?.duration;
  return { text: transcript.trim(), ...(typeof duration === "number" && Number.isFinite(duration) && duration >= 0 ? { durationSeconds: Math.ceil(duration) } : {}) };
}

export type Transcription = { text: string; used: TranscriptionModel; calls: AiCallRecord[] };
/** Thrown when nothing could be heard; `calls` are the requests that did reach a provider. */
export class TranscriptionFailed extends Error {
  constructor(readonly code: string, readonly calls: AiCallRecord[]) {
    super("voice transcription failed");
  }
}

type Deps = { fetchImpl?: typeof fetch; titles?: (marketId: string) => Promise<string[]>; groq?: typeof transcribeVoiceRecording };

/** `models`: the ones the spend policy allowed for this recording, in order. */
export async function transcribe(
  input: { audio: Buffer; mimeType: string; market: { id: string; countryCode: string }; models?: readonly TranscriptionModel[] },
  env: NodeJS.ProcessEnv = process.env,
  deps: Deps = {},
): Promise<Transcription> {
  const calls: AiCallRecord[] = [];
  let code = "NOT_CONFIGURED";
  for (const used of input.models ?? transcriptionModels(env)) {
    const kind = calls.length ? ("FALLBACK" as const) : ("PRIMARY" as const);
    try {
      let heard: { text: string; durationSeconds?: number };
      if (used.provider === DEEPGRAM_TRANSCRIPTION_MODEL.provider) {
        if (blocked(env)) continue;
        const terms = keyterms(dialectWords(input.market.countryCode), await (deps.titles ?? marketTitles)(input.market.id));
        heard = await viaDeepgram(input.audio, input.mimeType, deepgramLanguage(input.market.countryCode), terms, env, deps.fetchImpl ?? fetch);
      } else {
        heard = await (deps.groq ?? transcribeVoiceRecording)(input.audio, input.mimeType, env, { vocabulary: voiceVocabulary(input.market.countryCode, env) });
      }
      calls.push({ kind, outcome: "SUCCESS", ...used, ...(heard.durationSeconds !== undefined ? { audioSeconds: heard.durationSeconds } : { unitsUnreported: true }) });
      return { text: heard.text, used, calls };
    } catch (error) {
      code = error instanceof AIProviderError ? error.code : "UNAVAILABLE";
      const reached = !(error instanceof AIProviderError && error.code === "NOT_CONFIGURED" && !error.httpStatus);
      if (reached) calls.push({ kind, outcome: "FAILED", ...used, unitsUnreported: true });
    }
  }
  throw new TranscriptionFailed(code, calls);
}
