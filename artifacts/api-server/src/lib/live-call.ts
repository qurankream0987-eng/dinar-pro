/**
 * Jassim Live: a spoken call beside the chat (DINAR_JASSIM_LIVE=true with LIVEKIT_URL, LIVEKIT_API_KEY
 * and LIVEKIT_API_SECRET; off by default).
 *
 * The voice service (deploy/jassim-voice-agent) only hears and speaks. Each thing the user says goes
 * back to the user's own open chat, which sends it as an ordinary message under the user's session:
 * the same brain, cards, confirmations and plan limits, and no account access for the voice service.
 *
 * Money: a call is paid for by the minute, so its full length is taken from the day's minutes before
 * it starts. Ending it here closes the room at LiveKit and returns what was not used, by this
 * server's clock. A restart forgets the call: nothing is returned, and the voice service still ends it.
 *
 * DINAR_VOICE_SAVINGS=true adds each account's own minutes for the day and month (lib/media-usage.ts),
 * a call no longer than what is left of them, shorter spoken answers and a shorter wait in silence.
 */
import { randomBytes } from "node:crypto";
import { AccessToken, RoomAgentDispatch, RoomServiceClient, TrackSource } from "livekit-server-sdk";
import { type DailyAllowance, databaseAllowance, LIVE_CALL_USAGE } from "./daily-allowance";
import { logger } from "./logger";
import { elevenVoice } from "./voice-speech";
import { returnMedia, takeMedia, voiceSavingsEnabled } from "./media-usage";
import { dialectWords } from "./voice-dialect";
import { DEEPGRAM_TRANSCRIPTION_MODEL, deepgramLanguage, keyterms, marketTitles } from "./voice-transcription";
import { createDailyCounter } from "./voice-speech";

export const LIVE_AGENT_NAME = "jassim-live";
/** What a call's hearing is recorded as in the spend ledger. */
export const LIVE_CALL_MODEL = DEEPGRAM_TRANSCRIPTION_MODEL;

const bounded = (value: string | undefined, fallback: number, max: number) => {
  const parsed = Number(value?.trim() || NaN);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= max ? parsed : fallback;
};

/** The LiveKit server; undefined unless the switch is on and all three values are usable. */
export function liveServer(env: NodeJS.ProcessEnv = process.env): { url: string; api: string; key: string; secret: string } | undefined {
  if (env.DINAR_JASSIM_LIVE?.trim().toLowerCase() !== "true" || env.BDINAR_BLOCK_MODEL_CALLS === "1") return undefined;
  const key = env.LIVEKIT_API_KEY?.trim();
  const secret = env.LIVEKIT_API_SECRET?.trim();
  if (!key || !secret) return undefined;
  try {
    const url = new URL(env.LIVEKIT_URL?.trim() ?? "");
    const local = ["localhost", "127.0.0.1"].includes(url.hostname) && env.NODE_ENV !== "production";
    if (url.username || url.password || url.search || (url.protocol !== "wss:" && !(url.protocol === "ws:" && local))) return undefined;
    return { url: `${url.protocol}//${url.host}`, api: `${url.protocol === "wss:" ? "https:" : "http:"}//${url.host}`, key, secret };
  } catch {
    return undefined;
  }
}

/** What the page may connect to for a call. LiveKit Cloud answers from a nearby regional address. */
export function liveConnectOrigins(env: NodeJS.ProcessEnv = process.env): string[] {
  const server = liveServer(env);
  if (!server) return [];
  return [server.url, server.api, ...(server.url.endsWith(".livekit.cloud") ? ["wss://*.livekit.cloud", "https://*.livekit.cloud"] : [])];
}

export const liveCallMinutes = (env: NodeJS.ProcessEnv = process.env) => bounded(env.DINAR_LIVE_CALL_MINUTES, 5, 30);

/** Below this a call is not worth starting; however short, a call is charged at least the second number. */
const SHORTEST_CALL_SECONDS = 30;
const LEAST_CHARGED_SECONDS = 15;
/** What a spoken answer may hold when savings are on: about two sentences; the cards carry the rest. */
export const BRIEF_SPOKEN_CHARS = 220;
const BRIEF_SILENCE = { quietSeconds: 20, goodbyeSeconds: 10 };

type Rooms = Pick<RoomServiceClient, "createRoom" | "deleteRoom">;
type Deps = { rooms?: Rooms; allowance?: DailyAllowance; counter?: ReturnType<typeof createDailyCounter>; titles?: typeof marketTitles; now?: () => number; take?: typeof takeMedia; giveBack?: typeof returnMedia };
const counter = createDailyCounter();
type Call = { room: string; conversationId?: string; startedAt: number; day: string; seconds: number; planned: boolean };
const calls = new Map<string, Call>();

const roomsOf = (server: NonNullable<ReturnType<typeof liveServer>>, deps: Deps): Rooms =>
  deps.rooms ?? new RoomServiceClient(server.api, server.key, server.secret, { requestTimeout: 10 });
const dailySeconds = (env: NodeJS.ProcessEnv) => bounded(env.DINAR_LIVE_DAILY_MINUTES, 30, 100_000) * 60;

export type LiveStart =
  | { ok: true; url: string; token: string; room: string; maxSeconds: number }
  | { ok: false; reason: "OFF" | "ACCOUNT_LIMIT" | "PLAN_LIMIT" | "DAILY_LIMIT" | "UNAVAILABLE" };

export async function startLiveCall(input: { accountId: string; conversationId?: string; market: { id: string; countryCode: string }; limits?: { month: number; day: number }; /** DINAR_VOICE_PROFILES: the voices the service may use, the main one first, and the one to begin with. */ voices?: { start: string; ids: Record<string, string> } }, env: NodeJS.ProcessEnv = process.env, deps: Deps = {}): Promise<LiveStart> {
  const server = liveServer(env);
  if (!server) return { ok: false, reason: "OFF" };
  const now = deps.now ?? Date.now;
  await endLiveCall(input.accountId, undefined, env, deps);
  const planned = voiceSavingsEnabled(env);
  // With savings on, the account's own minutes (kept in the database) replace the count of calls.
  if (!planned && !(deps.counter ?? counter).take(`live:${input.accountId}`, bounded(env.DINAR_LIVE_ACCOUNT_DAILY_CALLS, 3, 1_000))) return { ok: false, reason: "ACCOUNT_LIMIT" };
  let seconds = liveCallMinutes(env) * 60;
  const day = new Date(now()).toISOString().slice(0, 10);
  const allowance = deps.allowance ?? databaseAllowance;
  const giveBack = (unused: number) => (deps.giveBack ?? returnMedia)(input.accountId, "CALL_SECONDS", unused, day, env).catch(() => undefined);
  if (planned) {
    seconds = input.limits ? await (deps.take ?? takeMedia)({ userId: input.accountId, kind: "CALL_SECONDS", want: seconds, min: SHORTEST_CALL_SECONDS, limits: input.limits, now: new Date(now()) }, env) : 0;
    if (!seconds) return { ok: false, reason: "PLAN_LIMIT" };
  }
  // Paid by the minute: when the day's count cannot be read, no call starts.
  if (!(await allowance(LIVE_CALL_USAGE, "LIVEKIT", seconds, dailySeconds(env), day).catch(() => false))) {
    if (planned) await giveBack(seconds);
    return { ok: false, reason: "DAILY_LIMIT" };
  }
  const room = `jassim-${randomBytes(12).toString("hex")}`;
  const terms = keyterms(dialectWords(input.market.countryCode), await (deps.titles ?? marketTitles)(input.market.id));
  try {
    // The voice service is called only here: a token used again after the call finds an empty room.
    await roomsOf(server, deps).createRoom({
      name: room,
      emptyTimeout: 30,
      departureTimeout: 10,
      maxParticipants: 2,
      // voiceConsent: the route starts a call only for an account that gave it; the service checks it again.
      agents: [new RoomAgentDispatch({ agentName: LIVE_AGENT_NAME, metadata: JSON.stringify({ language: deepgramLanguage(input.market.countryCode), keyterms: terms, maxSeconds: seconds, voiceId: input.voices?.ids[input.voices.start] ?? elevenVoice(env), ...(input.voices ? { voices: input.voices.ids } : {}), voiceConsent: true, ...(planned ? BRIEF_SILENCE : {}) }) })],
    });
  } catch (error) {
    logger.warn({ event: "live_call_room_failed", err: error instanceof Error ? error.name : "unknown" }, "live call could not start");
    await allowance(LIVE_CALL_USAGE, "LIVEKIT", -seconds, dailySeconds(env), day).catch(() => undefined);
    if (planned) await giveBack(seconds);
    return { ok: false, reason: "UNAVAILABLE" };
  }
  calls.set(input.accountId, { room, conversationId: input.conversationId, startedAt: now(), day, seconds, planned });
  // The identity is random: LiveKit never learns the account. Join within a minute; microphone only.
  const token = new AccessToken(server.key, server.secret, { identity: `caller-${randomBytes(8).toString("hex")}`, ttl: 60 });
  token.addGrant({ room, roomJoin: true, canSubscribe: true, canPublish: true, canPublishSources: [TrackSource.MICROPHONE], canPublishData: true });
  return { ok: true, url: server.url, token: await token.toJwt(), room, maxSeconds: seconds };
}

/** Closes the account's call; with `room`, only that one. Unused seconds return only once LiveKit confirms. */
export async function endLiveCall(accountId: string, room: string | undefined, env: NodeJS.ProcessEnv = process.env, deps: Deps = {}): Promise<boolean> {
  const call = calls.get(accountId);
  if (!call || (room !== undefined && call.room !== room)) return false;
  calls.delete(accountId);
  const server = liveServer(env);
  if (!server) return false;
  try {
    await roomsOf(server, deps).deleteRoom(call.room);
  } catch (error) {
    // Already gone (the voice service ended it) is closed too; anything else returns nothing.
    if ((error as { status?: unknown })?.status !== 404) return false;
  }
  const used = Math.ceil(((deps.now ?? Date.now)() - call.startedAt) / 1000);
  logger.info({ event: "live_call_ended", conversationId: call.conversationId, seconds: used }, "live call ended");
  const unused = call.seconds - Math.max(0, used);
  if (call.planned) await (deps.giveBack ?? returnMedia)(accountId, "CALL_SECONDS", call.seconds - Math.max(LEAST_CHARGED_SECONDS, used), call.day, env).catch(() => undefined);
  if (unused > 0) await (deps.allowance ?? databaseAllowance)(LIVE_CALL_USAGE, "LIVEKIT", -unused, dailySeconds(env), call.day).catch(() => undefined);
  return true;
}
