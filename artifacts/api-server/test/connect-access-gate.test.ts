/**
 * Jassim Connect PR-1 (owner decisions 2026-12-22): Connect stays hidden behind DINAR_CONNECT_ENABLED
 * (off: every Connect path is a JSON 404 and the chat offers no Connect tool), and joining Connect as
 * a business is for live Jassim Go / Jassim Pro subscribers once DINAR_CONNECT_PLAN_GATE is on.
 * Being a customer of a connected business stays open. Disposable loopback database; no model, no
 * provider, no payment.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { businessSubscriptions, connectTrials, db, pool, promotionProducts } from "@workspace/db";
import app from "../src/app";
import { assertConnectPlan, connectEnabled, connectPlanAllowed, connectPlanGateEnabled, CONNECT_PLAN_REQUIRED_MESSAGE, CONNECT_TRIAL_ENDED_MESSAGE, isConnectPath } from "../src/connect/access-gate";
import { connectJoinIntent, connectJoinTurn } from "../src/ai/connect-merchant-turn";
import { guestStoreLinkMessage, storeLinkIntent } from "../src/ai/connect-store-link-turn";
import { findConnectTools, useConnectTool } from "../src/connect/tool-router";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
const market = { id: "JO", currencyCode: "JOD" };
type Actor = { id: string; cookie: string };


async function call(path: string, actor?: Actor, body?: unknown) {
  const response = await fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { "content-type": "application/json", ...(actor ? { cookie: actor.cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: response.status, data, text };
}

async function register(label: string): Promise<Actor> {
  const response = await fetch(base + "/auth/register", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      displayName: label, phoneCountryCode: "+962", phoneNumber: `79${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`,
      accountCountry: "JO", password: "connect-gate-local-1", confirmPassword: "connect-gate-local-1", acceptTerms: true,
    }),
  });
  const data = await response.json();
  assert.equal(response.status, 201, JSON.stringify(data));
  return { id: data.user.id, cookie: response.headers.getSetCookie().find((x) => x.startsWith("bdinar_session="))!.split(";")[0]! };
}

async function grantGo(userId: string) {
  const productId = randomUUID();
  await db.insert(promotionProducts).values({
    id: productId, marketId: "JO", name: `Connect gate Go ${productId.slice(0, 8)}`, productType: "DINAR_BUSINESS", placement: "NONE", chargingMode: "SUBSCRIPTION",
    priceMinor: 7_000, currencyCode: "JOD", durationDays: 30, businessEntitlements: ["AI_USAGE_BUSINESS_GO"], enabled: true,
  });
  await db.insert(businessSubscriptions).values({
    id: randomUUID(), userId, marketId: "JO", planId: productId, planNameSnapshot: "Go", priceMinorSnapshot: 7_000, currencyCodeSnapshot: "JOD", periodDaysSnapshot: 30, pricingVersionSnapshot: 1,
    entitlementsSnapshot: ["AI_USAGE_BUSINESS_GO"], status: "ACTIVE", idempotencyKey: `cg-${randomUUID()}`, currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 86_400_000),
  });
}

function withEnv<T>(values: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
  const previous = Object.fromEntries(Object.keys(values).map((key) => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  return run().finally(() => {
    for (const [key, value] of Object.entries(previous)) if (value === undefined) delete process.env[key]; else process.env[key] = value;
  });
}

await test("CG-01 both flags are off unless set to exactly true", () => {
  assert.equal(connectEnabled({}), false);
  assert.equal(connectEnabled({ DINAR_CONNECT_ENABLED: "1" }), false);
  assert.equal(connectEnabled({ DINAR_CONNECT_ENABLED: " TRUE " }), true);
  assert.equal(connectPlanGateEnabled({}), false);
  assert.equal(connectPlanGateEnabled({ DINAR_CONNECT_PLAN_GATE: "true" }), true);
  for (const path of ["/connect", "/connect/partners", "/connect/provider/events", "/admin/connect/review", "/smart-store/cards/from-connector"]) assert.equal(isConnectPath(path), true, path);
  for (const path of ["/connections", "/connectivity", "/admin/connections", "/smart-store/cards", "/healthz"]) assert.equal(isConnectPath(path), false, path);
});

await test("CG-02 Connect off: every Connect path is the JSON 404 of an unknown path, and the chat offers no Connect tool", async () => {
  const owner = await register("مالك مخفي");
  await withEnv({ DINAR_CONNECT_ENABLED: undefined }, async () => {
    for (const [path, body] of [["/connect/partners", undefined], ["/connect/partners", { businessId: randomUUID() }], ["/connect/catalog", undefined], ["/connect/provider/events", {}]] as const) {
      const r = await call(path, owner, body);
      assert.equal(r.status, 404, `${path}: ${r.text}`);
      assert.deepEqual(r.data, { error: "Not found" }, "same body as any unknown path: nothing tells Connect exists");
    }
    assert.deepEqual(await findConnectTools({ actorId: owner.id, market: market as never, need: "احجز موعد" }), { connectedSystems: 0, tools: [] });
    assert.deepEqual(await useConnectTool({ actorId: owner.id, market: market as never, toolId: randomUUID(), arguments: {} }), { status: "REFUSED", refusal: "TOOL_NOT_AVAILABLE" });
    assert.equal((await call("/admin/connect/review", owner)).status, 403, "a non-admin is refused by the admin guard first, as for every admin path");
    assert.notEqual((await call("/healthz")).status, 404, "other routes are untouched");
  });
  await withEnv({ DINAR_CONNECT_ENABLED: "true" }, async () => {
    assert.equal((await call("/connect/partners", owner)).status, 200, "on: Connect answers again");
  });
});

await test("CG-03 plan gate off (default): joining stays as before for every account", async () => {
  const free = await register("مجاني بلا بوابة");
  await withEnv({ DINAR_CONNECT_ENABLED: "true", DINAR_CONNECT_PLAN_GATE: undefined }, async () => {
    assert.equal(await connectPlanAllowed(free.id, market), true);
    const r = await call("/connect/partners", free, { businessId: randomUUID() });
    assert.notEqual(r.data?.code, "CONNECT_PLAN_REQUIRED", r.text);
    const view = await call("/connect/partners", free);
    assert.equal(view.status, 200);
  });
});

await test("CG-04 plan gate on: a Free account is refused before anything is created; a live Go subscriber passes the gate", async () => {
  const free = await register("مجاني");
  const go = await register("مشترك جو");
  await grantGo(go.id);
  await withEnv({ DINAR_CONNECT_ENABLED: "true", DINAR_CONNECT_PLAN_GATE: "true" }, async () => {
    assert.equal(await connectPlanAllowed(free.id, market), false);
    assert.equal(await connectPlanAllowed(go.id, market), true);
    await assert.rejects(assertConnectPlan(free.id, market), (error: any) => error.status === 403 && error.code === "CONNECT_PLAN_REQUIRED");
    const integration = randomUUID();
    for (const [path, body] of [
      ["/connect/partners", { businessId: randomUUID() }],
      [`/connect/partners/${randomUUID()}/sites`, { domain: "example.jo" }],
      [`/connect/integrations/${integration}/api-tools`, { source: "DISCOVER" }],
      [`/connect/integrations/${integration}/credential`, { kind: "API_KEY_HEADER" }],
      [`/connect/integrations/${integration}/oauth/start`, {}],
    ] as const) {
      const refused = await call(path, free, body);
      assert.equal(refused.status, 403, `${path}: ${refused.text}`);
      assert.equal(refused.data.code, "CONNECT_PLAN_REQUIRED", path);
      assert.equal(refused.data.error ?? refused.data.message, CONNECT_PLAN_REQUIRED_MESSAGE, path);
      const passed = await call(path, go, body);
      assert.notEqual(passed.data?.code, "CONNECT_PLAN_REQUIRED", `${path}: Go passes the gate, then the usual checks: ${passed.text}`);
    }
    const listing = await call("/connect/partners", free);
    assert.equal(listing.status, 200, "reading stays open: the gate is on joining only");
    assert.deepEqual(await findConnectTools({ actorId: free.id, market: market as never, need: "احجز موعد" }).then((r) => r.tools), [], "a customer may still look for connected tools");
  });
});

async function say(actor: Actor, conversationId: string, message: string) {
  const response = await fetch(`${base}/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: actor.cookie }, body: JSON.stringify({ message }) });
  const raw = await response.text();
  const complete = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5))).find((event) => event.type === "complete");
  assert.ok(complete, `${message}: ${raw.slice(0, 300)}`);
  return String(complete.assistantMessage.body);
}
async function newConversation(actor: Actor) {
  const created = await call("/ai/conversations", actor, {});
  return (created.data.conversation?.id ?? created.data.id) as string;
}
const trialRows = async (userId: string) => db.select().from(connectTrials).where(eq(connectTrials.userId, userId));

await test("CG-05 «أريد جاسم كونكت»: the account's one three-day trial starts in the chat and opens joining", async () => {
  assert.ok(["أريد جاسم كونكت", "فعّل لي كونكت", "ابي اربط نشاطي بكونكت"].every(connectJoinIntent));
  assert.ok(!connectJoinIntent("ما هو جاسم كونكت؟"), "a question about Connect starts nothing");
  const guest = await connectJoinTurn({ market: market as never });
  assert.match(String(guest.result.prompt), /سجّل حسابًا في جاسم أولًا/, "a guest is asked to register");
  const seller = await register("تجربة كونكت");
  await withEnv({ DINAR_CONNECT_ENABLED: "true", DINAR_CONNECT_PLAN_GATE: "true" }, async () => {
    await assert.rejects(assertConnectPlan(seller.id, market), (error: any) => error.code === "CONNECT_PLAN_REQUIRED", "no trial before asking");
    const conv = await newConversation(seller);
    const started = await say(seller, conv, "أريد جاسم كونكت");
    assert.match(started, /بدأت تجربتك المجانية لجاسم كونكت: ثلاثة أيام/, started);
    const [row] = await trialRows(seller.id);
    assert.equal(row!.endsAt.getTime() - row!.startedAt.getTime(), 3 * 86_400_000);
    await assertConnectPlan(seller.id, market);
    const joined = await call("/connect/partners", seller, { businessId: randomUUID() });
    assert.notEqual(joined.data?.code, "CONNECT_PLAN_REQUIRED", joined.text);
    assert.match(await say(seller, conv, "فعّل لي كونكت"), /مستمرة حتى/, "asking again never restarts it");
    assert.equal((await trialRows(seller.id)).length, 1);
  });
});

await test("CG-06 after three days without Go/Pro: paused, told once in the next reply, back at once with Go", async () => {
  const seller = await register("انتهت التجربة");
  await withEnv({ DINAR_CONNECT_ENABLED: "true", DINAR_CONNECT_PLAN_GATE: "true" }, async () => {
    const conv = await newConversation(seller);
    await say(seller, conv, "أريد جاسم كونكت");
    const began = Date.now() - 4 * 86_400_000;
    await db.update(connectTrials).set({ startedAt: new Date(began), endsAt: new Date(began + 3 * 86_400_000) }).where(eq(connectTrials.userId, seller.id));
    const refused = await call("/connect/partners", seller, { businessId: randomUUID() });
    assert.equal(refused.status, 403, refused.text);
    assert.equal(refused.data.error ?? refused.data.message, CONNECT_TRIAL_ENDED_MESSAGE);
    const later = await newConversation(seller);
    const first = await say(seller, later, "اعرض إعلاناتي");
    assert.match(first, /انتهت تجربتك المجانية لجاسم كونكت/, `told in the first reply after it ended: ${first}`);
    assert.doesNotMatch(await say(seller, later, "اعرض إعلاناتي"), /انتهت تجربتك المجانية/, "told once");
    assert.match(await say(seller, later, "أريد جاسم كونكت"), /اشترك في جاسم جو أو جاسم برو/, "asking again: subscribe, no new trial");
    assert.equal((await trialRows(seller.id)).length, 1);
    await grantGo(seller.id);
    await assertConnectPlan(seller.id, market);
    assert.match(await say(seller, later, "أريد جاسم كونكت"), /يشمل جاسم كونكت/);
  });
});

await test("CG-08 the home Connect button: the card with the link field, once; then the chat is open to any talk", async () => {
  const seller = await register("زر كونكت");
  await withEnv({ DINAR_CONNECT_ENABLED: "true", DINAR_CONNECT_STORE_LINK: "true", DINAR_CONNECT_LINK_FLOW: "true" }, async () => {
    const turn = async (conversationId: string, message: string) =>
      (await fetch(`${base}/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: seller.cookie }, body: JSON.stringify({ message }) })).text();
    const conv = await newConversation(seller);
    const opened = await turn(conv, "أريد جاسم كونكت");
    assert.match(opened, /"type":"linkInput"/, opened.slice(0, 600));
    assert.doesNotMatch(opened, /افتح صفحة/);
    for (const talk of ["كيفك اليوم؟", "بدي جوال مستعمل"]) assert.doesNotMatch(await turn(conv, talk), /connect-intro|connectStoreLink|أرسل رابط/, talk);
    assert.deepEqual(storeLinkIntent("اربط متجري https://shop.example"), { kind: "LINK", address: "https://shop.example" }, "what the card's field sends is read as a link");
    const guest = await connectJoinTurn({ market: market as never });
    assert.equal((guest.result as any).displaySurface, undefined, "a guest is asked to register first");
  });
});

await test("CG-09 a visitor who sends a store link gets the sign-up card, and the link continues in the new account", async () => {
  const previous = { DINAR_CONNECT_ENABLED: "true", DINAR_CONNECT_STORE_LINK: "true", DINAR_CONNECT_LINK_FLOW: "true", DINAR_CONNECT_EASY_LINK: "true" };
  await withEnv(previous, async () => {
    const chosen = await fetch(`${base}/account/market`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ marketId: "JO" }) });
    assert.equal(chosen.status, 200, await chosen.text());
    const visitor = { id: "", cookie: chosen.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ") };
    const preview = async (message: string, history: { actor: string; body: string }[] = []) => {
      const response = await call("/ai/preview", visitor, { message, marketId: "JO", history });
      assert.equal(response.status, 200, response.text);
      return response.data;
    };
    const isSignUp = (data: any) => data.requiresAuth === true && data.blocks?.[0]?.payload?.surface === "AUTH" && data.blocks[0].payload.authMode === "REGISTER";
    const linked = await preview("اربط متجري https://shop.example.com");
    assert.ok(isSignUp(linked), JSON.stringify(linked));
    assert.match(linked.body, /shop\.example\.com/);
    assert.match(linked.body, /لم يُنشأ شيء/);
    assert.ok(isSignUp(await preview("اربط متجري بمفتاح")), "linking by a key needs an account too");
    assert.ok(isSignUp(await preview("https://shop.example.com", [{ actor: "USER", body: "اربط متجري" }, { actor: "ASSISTANT", body: "سجّل حسابًا" }])), "the address alone, right after asking to link");
    assert.equal(guestStoreLinkMessage("https://shop.example.com", ["كيفك اليوم؟"]), undefined, "a bare link after other talk is not a store to link");
    assert.equal(guestStoreLinkMessage("بدي جوال مستعمل", ["اربط متجري"]), undefined);

    const seller = await register("زائر صار بائعًا");
    const moved = await call("/ai/conversations/guest-handoff", seller, {
      handoffId: randomUUID(), userId: seller.id, marketId: "JO",
      messages: [{ id: randomUUID(), actor: "USER", body: "اربط متجري" }, { id: randomUUID(), actor: "ASSISTANT", body: "أنشئ حسابك المجاني." }],
    });
    assert.ok(moved.status < 300, moved.text);
    const said = (await call(`/ai/conversations/${moved.data.conversation.id}/turns`, seller, { message: "https://shop.example.com" })).text;
    assert.match(said, /"testId":"connect-scan"/, said.slice(0, 900));
    assert.match(said, /shop\.example\.com/);
  });
  await withEnv({ ...previous, DINAR_CONNECT_STORE_LINK: undefined }, async () =>
    assert.equal(guestStoreLinkMessage("اربط متجري https://shop.example.com"), undefined, "off: as before"));
});

await test("CG-07 Connect off: the sentence starts no trial and says nothing about Connect", async () => {
  const seller = await register("كونكت مطفأ");
  await withEnv({ DINAR_CONNECT_ENABLED: undefined, DINAR_CONNECT_PLAN_GATE: "true" }, async () => {
    const body = await say(seller, await newConversation(seller), "أريد جاسم كونكت");
    assert.doesNotMatch(body, /تجربتك المجانية/, body);
    assert.equal((await trialRows(seller.id)).length, 0);
  });
});

await new Promise<void>((resolve) => server.close(() => resolve()));
await pool.end();
