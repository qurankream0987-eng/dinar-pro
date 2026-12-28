/**
 * E2E blocker (owner roadmap 2026-12-21): intent misreads where a fixed rule answered with the wrong
 * surface before the model could, found by running antigravity/v2-lab's chat-intent cases through
 * the real conversation API. Each case is checked end to end, with the old route kept beside it.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, markets, offers, pool } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.DINAR_JASSIM_ADS = "true"; // «حملاتي» is answered by the campaign list, not the "switched off" notice
process.env.BDINAR_PROMOTIONS_ENABLED = "true";

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  await pool.end();
});
let ip = 0;
async function req(path: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(`${origin}/api${path}`, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.51.3.${(ip++ % 250) + 1}` },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const text = await r.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: r.status, data, text, cookie: r.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
async function turn(cookie: string, conv: string, message: string) {
  const r = await fetch(`${origin}/api/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie, origin }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
  const raw = await r.text();
  const done = raw
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => {
      try {
        return JSON.parse(l.slice(5));
      } catch {
        return {};
      }
    })
    .find((e: any) => e.type === "complete");
  const payloads = (done?.assistantMessage?.blocks ?? []).map((x: any) => x.payload);
  return { payloads, payload: payloads.find((p: any) => p?.managementPreview) ?? payloads.find((p: any) => p?.draft) ?? payloads[0] ?? {}, body: String(done?.assistantMessage?.body ?? "") };
}
async function seller(name: string) {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const n = `79${String((Date.now() * 3 + 7907 * ip++) % 10_000_000).padStart(7, "0")}`;
  const created = await req("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber: n, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  await req("/account/market", "PATCH", { marketId: "JO" }, created.cookie);
  return created.cookie;
}






const route = (t: { payloads: any[] }) => t.payloads.map((p: any) => [p?.surface, p?.draftStep, p?.kind].filter(Boolean).join("/")).join(",");
const CASES: Array<[message: string, expected: RegExp, why: string]> = [
  ["راويني شقق للبيع بالبصرة", /^(?!SELL)/u, "a show-me verb browses listings for sale; it is not the user's own sale"],
  ["اعرض السماعات", /^(?!SELL)/u, "the things by name: a request to see them"],
  ["اعرض الجوالات المتوفرة", /^(?!SELL)/u, "the same with a description"],
  ["اعرض السيارة للبيع", /^SELL\//u, "«للبيع» keeps it a sale"],
  ["وريني سيارات للبيع", /^(?!SELL)/u, "the same with «وريني»"],
  ["أبيع شقة للبيع في عمان", /^SELL\//u, "the user's own sale stays a sale"],
  ["اعرض لابتوبي للبيع بـ300 دينار", /^SELL\//u, "«اعرض» with a price stays a sale"],
  ["اعرض لي حملاتي النشطة", /^PROMOTION/u, "the user's campaigns, not a search"],
  ["أريد ألغي الإعلان المسودة", /^SELL\/cancelled/u, "a cancel of the draft, not a search"],
  ["ألغي الإعلان المسودة", /^SELL\/cancelled/u, "the short form, with paid ads switched on"],
  ["أوقف الإعلان", /^PROMOTION/u, "stopping a running ad stays with the campaigns"],
  ["كم متبقي من رسائلي اليوم؟", /^AI_USAGE/u, "the AI allowance, not the inbox"],
  ["رسائلي", /^INQUIRY_LIST/u, "the inbox stays the inbox"],
  ["عندي 5 قطع ملابس رياضية بسعر 25 دولار", /^SELL\//u, "pieces with a price are a sale, not a search"],
  ["سويلي إعلان لغرفة نوم تركية", /^SELL\//u, "«سويلي إعلان» starts a sale"],
];

test("IR-01 each case reaches its surface through the real conversation runtime", async () => {
  const cookie = await seller("مستخدم المسارات");
  for (const [message, expected, why] of CASES) {
    const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
    const reply = await turn(cookie, conv, message);
    assert.match(route(reply), expected, `${message} — ${why}: ${route(reply)} ${reply.body.slice(0, 120)}`);
    if (message.includes("حملاتي")) assert.match(reply.body, /لا توجد لديك حملات نشطة/u, "the user's own (empty) campaign list");
  }
});
