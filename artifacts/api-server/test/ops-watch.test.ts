/**
 * Phase 7 — alerts, the daily health report, and a backup that is really restored.
 * Loopback database only; nothing leaves the test.
 */
import { mock, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { db, messages, pool, users } from "@workspace/db";
import app from "../src/app";
import { collectOpsMetrics } from "../src/lib/ops-metrics";
import { healthReportText, noteOpsSignal, resetOpsWatchForTests, sendDailyHealthReport } from "../src/lib/ops-watch";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.DINAR_OPS_WATCH = "on";
const sent: string[] = [];
const send = async (event: string) => void sent.push(event);

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
async function post(path: string, body: unknown, cookie = "") {
  const response = await fetch(`${origin}/api${path}`, { method: "POST", headers: { "content-type": "application/json", origin, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
  return { status: response.status, text: await response.text(), cookie: response.headers.getSetCookie().find((value) => value.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
let phone = Date.now() % 10_000_000;
async function register(displayName: string) {
  const password = "ops-watch-password-1";
  const answer = await post("/auth/register", { displayName, phoneCountryCode: "+962", phoneNumber: `79${(phone++ % 10_000_000).toString().padStart(7, "0")}`, accountCountry: "JO", password, confirmPassword: password, acceptTerms: true });
  assert.equal(answer.status, 201, answer.text);
  return { cookie: answer.cookie, id: JSON.parse(answer.text).user.id as string };
}
const chat = async (cookie: string) => JSON.parse((await post("/ai/conversations", {}, cookie)).text).id as string;
const say = async (conversation: string, message: string, cookie: string) => (await post(`/ai/conversations/${conversation}/turns`, { message, clientMessageId: randomUUID() }, cookie)).text;

await test("OW-1 many errors make one alert, a few make none, and it is quiet for half an hour after", () => {
  resetOpsWatchForTests();
  const at = 1_000_000_000_000;
  for (let i = 0; i < 9; i += 1) assert.equal(noteOpsSignal("SERVER_ERROR", at + i, send as never), false);
  assert.equal(noteOpsSignal("SERVER_ERROR", at + 9, send as never), true);
  for (let i = 10; i < 60; i += 1) assert.equal(noteOpsSignal("SERVER_ERROR", at + i, send as never), false);
  assert.deepEqual(sent, ["admin.server_errors"]);
  // The same number spread over a day is not an incident.
  resetOpsWatchForTests();
  for (let i = 0; i < 40; i += 1) assert.equal(noteOpsSignal("SERVER_ERROR", at + i * 36 * 60_000, send as never), false);
  resetOpsWatchForTests();
  process.env.DINAR_OPS_WATCH = "off";
  for (let i = 0; i < 40; i += 1) assert.equal(noteOpsSignal("SERVER_ERROR", at + i, send as never), false, "off");
  process.env.DINAR_OPS_WATCH = "on";
  sent.length = 0;
});

await test("OW-2 the report counts failures, unanswered messages and not the user's own Stop", async () => {
  const user = await register("صاحب محادثة");
  const conversation = await chat(user.cookie);
  const from = new Date(Date.now() - 60 * 60_000);
  const before = await collectOpsMetrics(from, new Date(Date.now() + 1_000));
  const old = new Date(Date.now() - 20 * 60_000);
  const row = (metadata: Record<string, unknown>) => ({ id: randomUUID(), conversationId: conversation, senderId: user.id, actor: "USER" as const, body: "نص خاص لا يظهر", metadata, createdAt: old });
  await db.insert(messages).values([row({ turnStatus: "completed" }), row({ turnStatus: "failed" }), row({ turnStatus: "failed", stoppedByUser: true }), row({ turnStatus: "pending" }), row({ turnStatus: "uncertain" })]);
  const after = await collectOpsMetrics(from, new Date(Date.now() + 1_000));
  assert.equal(after.turns.total - before.turns.total, 5);
  assert.equal(after.turns.failed - before.turns.failed, 1);
  assert.equal(after.turns.stuck - before.turns.stuck, 1);
  assert.equal(after.turns.uncertain - before.turns.uncertain, 1);
  assert.equal(after.chats - before.chats, 1);
  const text = healthReportText(after);
  assert.match(text, /يحتاج انتباهك/u);
  assert.doesNotMatch(text, /نص خاص|صاحب محادثة/u);
  assert.match(healthReportText({ ...after, turns: { total: 3, failed: 0, stuck: 0, uncertain: 0 } }), /لا أعطال مسجلة/u);
});

await test("OW-3 the owner reads it in the chat; another account gets nothing of it", async () => {
  const admin = await register("مدير");
  await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin.id));
  const forAdmin = await say(await chat(admin.cookie), "صحة النظام", admin.cookie);
  assert.match(forAdmin, /آخر 24 ساعة/u, forAdmin.slice(-600));
  const other = await register("مستخدم");
  assert.doesNotMatch(await say(await chat(other.cookie), "صحة النظام", other.cookie), /آخر 24 ساعة|استدعاء بتكلفة/u);
});

await test("OW-4 one report a day, however many servers ask", async () => {
  const day = new Date();
  day.setUTCHours(9, 0, 0, 0);
  const early = new Date(day);
  early.setUTCHours(3);
  assert.equal(await sendDailyHealthReport(early, send as never), false, "not before the hour");
  // A read that fails does not use up the day.
  const readFails = mock.method(db, "execute", async () => { throw new Error("read failed"); });
  await assert.rejects(sendDailyHealthReport(day, send as never), /read failed/);
  readFails.mock.restore();
  const answers = await Promise.all([1, 2, 3].map(() => sendDailyHealthReport(day, send as never)));
  assert.equal(answers.filter(Boolean).length, 1);
  assert.deepEqual(sent, ["admin.daily_health"]);
});

await test("OW-5 a backup restores into an empty database with every table, row and migration", { timeout: 120_000 }, async (t) => {
  const bin = ["/usr/lib/postgresql/18/bin", "/usr/lib/postgresql/17/bin", "/usr/lib/postgresql/16/bin"].find((path) => existsSync(join(path, "pg_restore")));
  if (!bin) return t.skip("no PostgreSQL client tools on this machine");
  const source = new URL(process.env.DATABASE_URL!);
  assert.ok(["127.0.0.1", "localhost"].includes(source.hostname), "loopback only");
  const name = `dinar_test_restore_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const target = new URL(source);
  target.pathname = `/${name}`;
  const folder = mkdtempSync(join(tmpdir(), "dinar-restore-"));
  const run = (tool: string, args: string[]) => execFileSync(join(bin, tool), args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const counts = (url: URL) => {
    const tables = run("psql", [url.href, "-Atc", "select format('%I.%I', table_schema, table_name) from information_schema.tables where table_type='BASE TABLE' and table_schema in ('public','drizzle') order by 1"]).trim().split("\n");
    return run("psql", [url.href, "-Atc", tables.map((table) => `select '${table}=' || count(*) from ${table}`).join(" union all ") + " order by 1"]).trim();
  };
  const [{ n }] = (await pool.query("select count(*)::int as n from conversations")).rows as [{ n: number }];
  assert.ok(n > 0, "there is something to lose");
  try {
    const dump = join(folder, "db.dump");
    run("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", "--file", dump, source.href]);
    await pool.query(`create database ${name}`);
    run("pg_restore", ["--no-owner", "--no-privileges", "--exit-on-error", "--dbname", target.href, dump]);
    const original = counts(source);
    assert.equal(counts(target), original);
    assert.match(original, /drizzle\.__drizzle_migrations=\d+/u);
    console.log("RESTORE_OK", JSON.stringify({ tables: original.split("\n").length }));
  } finally {
    await pool.query(`drop database if exists ${name} with (force)`);
    rmSync(folder, { recursive: true, force: true });
  }
});

await test("OW-7 a real chat records its wait, its searches and the ones that found nothing", async () => {
  const user = await register("باحث");
  const conversation = await chat(user.cookie);
  const from = new Date(Date.now() - 60 * 60_000);
  const before = await collectOpsMetrics(from, new Date(Date.now() + 1_000));
  await say(conversation, "ابحث عن زعنفة غواص بنفسجية نادرة", user.cookie);
  await say(conversation, "شكرا", user.cookie);
  const after = await collectOpsMetrics(from, new Date(Date.now() + 1_000));
  assert.equal(after.replies.timed - before.replies.timed, 2);
  assert.ok(after.replies.totalP50Ms > 0 && after.replies.firstP50Ms <= after.replies.totalP50Ms);
  assert.ok(after.replies.slowest.length && after.replies.slowest.every(({ tool }) => tool && tool !== "unknown"), JSON.stringify(after.replies.slowest));
  assert.equal(after.search.runs - before.search.runs, 1);
  assert.equal(after.search.empty - before.search.empty, 1);
  assert.equal(after.longChats.chats, before.longChats.chats);
  // The timing stays on the server: the reader of the chat never receives it.
  const history = await (await fetch(`${origin}/api/ai/conversations/${conversation}`, { headers: { cookie: user.cookie } })).text();
  assert.match(history, /زعنفة/u);
  assert.doesNotMatch(history, /firstMs|totalMs/u);
  console.log("KINDS", JSON.stringify((await pool.query("select query->>'kind' k, query->>'type' t, jsonb_array_length(resource_ids) n from ai_result_sets where conversation_id=$1", [conversation])).rows));
});

await test("OW-6 when the database drops every connection, the next requests work without a restart", async () => {
  const user = await register("بعد الانقطاع");
  const conversation = await chat(user.cookie);
  const killer = await pool.connect();
  await killer.query("select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()");
  killer.release();
  await new Promise((resolve) => setTimeout(resolve, 200));
  for (let i = 0; i < 5; i += 1) assert.equal((await fetch(`${origin}/api/auth/me`, { headers: { cookie: user.cookie } })).status, 200);
  assert.match(await say(conversation, "شكرا", user.cookie), /"type":"complete"/u);
});

server.close();
await pool.end();
