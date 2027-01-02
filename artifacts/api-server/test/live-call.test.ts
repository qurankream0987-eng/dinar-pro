/** Jassim Live: off by default, one bounded call per account, minutes counted before they are bought. LiveKit is a double. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { TokenVerifier } from "livekit-server-sdk";
import { and, eq } from "drizzle-orm";
import { db, embeddingUsageDaily } from "@workspace/db";
import app from "../src/app";
import { databaseAllowance, LIVE_CALL_USAGE } from "../src/lib/daily-allowance";
import { endLiveCall, LIVE_AGENT_NAME, liveConnectOrigins, liveServer, startLiveCall } from "../src/lib/live-call";
import { createDailyCounter } from "../src/lib/voice-speech";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_SC06_ACCEPTANCE");
const env = { DINAR_JASSIM_LIVE: "true", LIVEKIT_URL: "wss://jassim.livekit.cloud", LIVEKIT_API_KEY: "key", LIVEKIT_API_SECRET: "secret-that-is-long-enough-for-hs256" } as NodeJS.ProcessEnv;
const market = { id: "m", countryCode: "JO" };
const titles = async () => ["غسالة سامسونج"];

function double(fail?: "create" | "delete") {
  const created: any[] = [];
  const deleted: string[] = [];
  const taken: number[] = [];
  let at = Date.parse("2026-12-24T10:00:00Z");
  return {
    created, deleted, taken,
    pass: (seconds: number) => { at += seconds * 1000; },
    deps: {
      rooms: {
        createRoom: async (options: any) => { if (fail === "create") throw new Error("down"); created.push(options); return {} as any; },
        deleteRoom: async (room: string) => { if (fail === "delete") throw new Error("down"); deleted.push(room); },
      },
      allowance: async (_usage: string, _provider: string, amount: number) => { taken.push(amount); return true; },
      counter: createDailyCounter(), titles, now: () => at,
    },
  };
}

test("LC-1 off unless switched on with a safe address and both keys", () => {
  assert.ok(liveServer(env));
  for (const change of [{ DINAR_JASSIM_LIVE: "" }, { LIVEKIT_API_KEY: "" }, { LIVEKIT_API_SECRET: "" }, { LIVEKIT_URL: "" }, { LIVEKIT_URL: "ws://evil.example" }, { LIVEKIT_URL: "wss://user:pw@x.example" }, { BDINAR_BLOCK_MODEL_CALLS: "1" }])
    assert.equal(liveServer({ ...env, ...change }), undefined, JSON.stringify(change));
  assert.deepEqual(liveConnectOrigins({}), []);
  assert.deepEqual(liveConnectOrigins(env), ["wss://jassim.livekit.cloud", "https://jassim.livekit.cloud", "wss://*.livekit.cloud", "https://*.livekit.cloud"]);
  assert.deepEqual(liveConnectOrigins({ ...env, LIVEKIT_URL: "wss://call.example" }), ["wss://call.example", "https://call.example"]);
});

test("LC-2 a call: a private room for two, the voice service sent for, a short microphone-only token", async () => {
  const d = double();
  const call = await startLiveCall({ accountId: "acct-1", market }, env, d.deps);
  assert.ok(call.ok);
  assert.equal(call.maxSeconds, 300);
  const [room] = d.created;
  assert.equal(room.name, call.room);
  assert.equal(room.maxParticipants, 2);
  assert.equal(room.agents[0].agentName, LIVE_AGENT_NAME);
  const metadata = JSON.parse(room.agents[0].metadata);
  assert.equal(metadata.language, "ar-JO");
  assert.equal(metadata.maxSeconds, 300);
  assert.ok(metadata.keyterms.includes("غسالة سامسونج") && metadata.keyterms.includes("هسا"));
  const claims = await new TokenVerifier("key", env.LIVEKIT_API_SECRET!).verify(call.token);
  assert.deepEqual([claims.video?.room, claims.video?.roomJoin, claims.video?.canPublishSources, claims.video?.roomAdmin, claims.video?.roomCreate], [call.room, true, ["microphone"], undefined, undefined]);
  assert.equal(JSON.stringify([claims, room]).includes("acct-1"), false, "LiveKit never learns the account");
  await endLiveCall("acct-1", call.room, env, d.deps);
});

test("LC-3 minutes: taken in full first; the unused part returns once, only when the room is really closed", async () => {
  const d = double();
  const call = await startLiveCall({ accountId: "a", market }, env, d.deps);
  assert.ok(call.ok);
  d.pass(70);
  assert.equal(await endLiveCall("b", call.room, env, d.deps), false, "another account cannot end it");
  assert.equal(await endLiveCall("a", "jassim-other", env, d.deps), false);
  assert.equal(await endLiveCall("a", call.room, env, d.deps), true);
  assert.equal(await endLiveCall("a", call.room, env, d.deps), false, "a repeated end returns nothing more");
  assert.deepEqual(d.taken, [300, -230]);
  const stuck = double("delete");
  const second = await startLiveCall({ accountId: "a", market }, env, stuck.deps);
  assert.ok(second.ok);
  assert.equal(await endLiveCall("a", second.room, env, stuck.deps), false);
  assert.deepEqual(stuck.taken, [300], "not confirmed closed: nothing returned");
});

test("LC-4 limits: calls per account, the day's minutes, one call at a time, and a failed start costs nothing", async () => {
  const d = double();
  for (let i = 0; i < 3; i++) assert.ok((await startLiveCall({ accountId: "a", market }, env, d.deps)).ok);
  assert.equal(d.deleted.length, 2, "a new call closes the one before it");
  assert.deepEqual(await startLiveCall({ accountId: "a", market }, env, d.deps), { ok: false, reason: "ACCOUNT_LIMIT" });
  for (const allowance of [async () => false, async () => { throw new Error("db down"); }])
    assert.deepEqual(await startLiveCall({ accountId: "c", market }, env, { ...d.deps, allowance }), { ok: false, reason: "DAILY_LIMIT" });
  const down = double("create");
  assert.deepEqual(await startLiveCall({ accountId: "d", market }, env, down.deps), { ok: false, reason: "UNAVAILABLE" });
  assert.deepEqual(down.taken, [300, -300]);
});

test("LC-5 the database count goes back by exactly what is returned, and never past the cap", async () => {
  const day = "2001-01-01";
  await db.delete(embeddingUsageDaily).where(and(eq(embeddingUsageDaily.day, day), eq(embeddingUsageDaily.endpoint, LIVE_CALL_USAGE)));
  const take = (amount: number) => databaseAllowance(LIVE_CALL_USAGE, "LIVEKIT", amount, 600, day);
  assert.deepEqual([await take(300), await take(300), await take(300), await take(-230), await take(300), await take(230)], [true, true, false, true, false, true]);
  const [row] = await db.select().from(embeddingUsageDaily).where(and(eq(embeddingUsageDaily.day, day), eq(embeddingUsageDaily.endpoint, LIVE_CALL_USAGE)));
  assert.equal(row!.calls, 600);
});

test("LC-7 a token opens its own room only", async () => {
  const d = double();
  const one = await startLiveCall({ accountId: "one", market }, env, d.deps);
  const two = await startLiveCall({ accountId: "two", market }, env, d.deps);
  assert.ok(one.ok && two.ok);
  const claims = await new TokenVerifier("key", env.LIVEKIT_API_SECRET!).verify(one.token);
  assert.equal(claims.video?.room, one.room);
  assert.notEqual(one.room, two.room);
  assert.equal(await endLiveCall("one", two.room, env, d.deps), false);
  for (const id of ["one", "two"]) await endLiveCall(id, undefined, env, d.deps);
});

test("LC-6 a visitor learns only whether calls are on, a call needs an account, and the page may reach LiveKit only when calls are on", async () => {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
  try {
    const off = await fetch(`${base}/ai/live`);
    assert.equal(off.status, 200);
    assert.equal((await off.json() as any).enabled, false);
    assert.doesNotMatch(off.headers.get("content-security-policy")!, /livekit/);
    const post = await fetch(`${base}/ai/live/calls`, { method: "POST", headers: { "Content-Type": "application/json", origin: base.replace("/api", "") }, body: "{}" });
    assert.equal(post.status, 401);
    Object.assign(process.env, env);
    delete process.env.BDINAR_BLOCK_MODEL_CALLS;
    const on = await fetch(`${base}/ai/live`);
    assert.deepEqual(Object.keys(await on.clone().json() as any).sort(), ["enabled", "maxMinutes"]);
    assert.equal((await on.json() as any).enabled, true);
    const visitor = await fetch(`${base}/ai/live/calls`, { method: "POST", headers: { "Content-Type": "application/json", origin: base.replace("/api", "") }, body: "{}" });
    assert.equal(visitor.status, 401);
    assert.match(on.headers.get("content-security-policy")!, /connect-src [^;]*wss:\/\/jassim\.livekit\.cloud/);
  } finally {
    for (const name of Object.keys(env)) delete process.env[name];
    process.env.BDINAR_BLOCK_MODEL_CALLS = "1";
    server.close();
  }
});
