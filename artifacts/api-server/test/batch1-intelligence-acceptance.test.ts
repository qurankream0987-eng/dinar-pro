/**
 * Batch One — General Intelligence, Intent Understanding, Multi-Step Read-Only Loop,
 * Inventory Analysis, Wholesale/Supplier Routing, and Privacy/Ownership Regression.
 * Runs against disposable PostgreSQL with a scripted model gateway (zero paid calls).
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, offers, pool } from "@workspace/db";
import app from "../src/app";
import type { ConversationModelGateway } from "../src/ai/model-gateway";
import { executeModelTool, modelToolDefinitions, ToolRejectedError } from "../src/ai/tool-registry";
import { isReadOnlyAgentLoopEnabled, runBoundedReadOnlyLoop } from "../src/ai/read-only-agent-loop";
import { marketFor } from "../src/lib/markets";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { uploadListingPhoto } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

let scriptedHandler: (lastUserText: string) => Record<string, unknown> = () => ({
  responseKind: "CONVERSATIONAL_RESPONSE",
  confidence: 0.9,
  conversationalReply: "تفضل، كيف أساعدك؟",
});
let modelCallCount = 0;

app.locals.conversationModelGateway = {
  providerInfo: { provider: "OPENAI_COMPATIBLE", requestedModel: "fx/batch1-intelligence" },
  async proposeToolCall(messages) {
    modelCallCount += 1;
    const last = String(messages.filter((m) => m.role === "user").at(-1)?.content ?? "");
    return {
      id: `call-${modelCallCount}`,
      name: "dinarConversationTurn",
      arguments: JSON.stringify({
        responseKind: "CONVERSATIONAL_RESPONSE",
        confidence: 0.92,
        conversationalReply: "فهمت طلبك.",
        ...scriptedHandler(last),
      }),
      usage: { inputTokens: 120, outputTokens: 30 },
    } as any;
  },
} as ConversationModelGateway;

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const base = `${origin}/api`;

let ipSeq = 1;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": `198.51.101.${(ipSeq++ % 240) + 1}`,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await res.text();
  let data: any;
  try {
    data = raw ? JSON.parse(raw) : undefined;
  } catch {
    data = undefined;
  }
  return { status: res.status, data, raw, cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "" };
}

const phoneSeed = 55_700_000 + ((Date.now() + process.pid) % 30_000);
let phoneOffset = 0;
async function registerActor(label: string) {
  const phoneNumber = String(phoneSeed + 3 * phoneOffset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", {
    challengeId: started.data.challengeId,
    code: started.data.developmentCode,
  });
  const password = `B1-${randomUUID().slice(0, 10)}!`;
  const reg = await request("/auth/register", "POST", {
    displayName: `B1 ${label}`,
    accountCountry: "KW",
    phoneCountryCode: "+965",
    phoneNumber,
    password,
    confirmPassword: password,
    acceptTerms: true,
    verificationToken: verified.data.verificationToken,
  });
  assert.equal(reg.status, 201, reg.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, reg.cookie)).status, 200);
  return { id: reg.data.user.id as string, cookie: reg.cookie };
}

async function createConversation(cookie: string) {
  const res = await request("/ai/conversations", "POST", {}, cookie);
  assert.equal(res.status, 201, res.raw);
  return res.data.id as string;
}

async function sendTurn(cookie: string, conversationId: string, message: string) {
  const before = modelCallCount;
  const res = await fetch(`${base}/ai/conversations/${conversationId}/turns`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify({ message }),
  });
  const raw = await res.text();
  assert.equal(res.status, 200, raw);
  const complete = raw
    .split(/\r?\n/)
    .filter((l) => l.startsWith("data:"))
    .map((l) => JSON.parse(l.slice(5)))
    .find((e) => e.type === "complete");
  assert.ok(complete, raw);
  return {
    body: String(complete.assistantMessage.body),
    blocks: (complete.assistantMessage.blocks ?? []) as Array<{ type: string; payload: any }>,
    modelCalls: modelCallCount - before,
  };
}

await test("B1-01 readInventoryAnalysis computes exact server stock counts and isolates by owner", async () => {
  const sellerA = await registerActor("SellerA");
  const sellerB = await registerActor("SellerB");
  const photoA = await uploadListingPhoto(base, sellerA.cookie);
  const photoB = await uploadListingPhoto(base, sellerB.cookie);

  // Create 3 listings for sellerA: 1 out-of-stock (1 available, 1 reserved), 1 low-stock (2 available), 1 healthy (10 available)
  const makeListing = async (cookie: string, photo: string, title: string, qty: number | null, mode: "LIMITED" | "UNLIMITED" = "LIMITED") => {
    const r = await request("/listings", "POST", {
      title,
      description: `${title} وصف اختبار المخزون`,
      category: "إلكترونيات",
      categoryId: "electronics",
      area: "خلدا",
      city: "عمان",
      attributes: { condition: "جديد" },
      unitPrice: "25",
      inventoryMode: mode,
      availableQuantity: qty,
      fulfilmentType: "PICKUP",
      imageUrl: photo,
      imageUrls: [],
      contactSharing: { phone: true, whatsapp: false },
    }, cookie);
    assert.equal(r.status, 201, r.raw);
    return r.data.id as string;
  };

  const outId = await makeListing(sellerA.cookie, photoA, "شاحن نافد", 1);
  await db.update(offers).set({ reservedQuantity: 1 }).where(eq(offers.id, outId));
  const lowId = await makeListing(sellerA.cookie, photoA, "كيبل منخفض المخزون", 2);
  await makeListing(sellerA.cookie, photoA, "سماعة مخزون وفير", 10);
  await makeListing(sellerB.cookie, photoB, "منتج بائع آخر", 1);

  const market = await marketFor({ actor: { activeMarketId: "JO" } });
  const convA = await createConversation(sellerA.cookie);

  // Tool must appear in modelToolDefinitions when actorId is signed in
  const defs = modelToolDefinitions({ conversationId: convA, market, actorId: sellerA.id, currentMessageId: randomUUID() });
  assert.ok(defs.some((d) => d.name === "readInventoryAnalysis"), "readInventoryAnalysis exposed to model");

  const executed = await executeModelTool("readInventoryAnalysis", JSON.stringify({ lowStockThreshold: 3 }), {
    conversationId: convA,
    market,
    actorId: sellerA.id,
    currentMessageId: randomUUID(),
  });
  const analysis = (executed.result as any).inventoryAnalysis;
  assert.equal(analysis.totalListings, 3, "only sellerA's 3 listings");
  assert.equal(analysis.outOfStock.length, 1);
  assert.equal(analysis.outOfStock[0].id, outId);
  assert.equal(analysis.lowStock.length, 1);
  assert.equal(analysis.lowStock[0].id, lowId);
  assert.equal(analysis.lowStock[0].remaining, 2);
  assert.equal(analysis.healthyStockCount, 1);
  assert.ok(!JSON.stringify(analysis).includes("منتج بائع آخر"), "never leaks another seller's inventory");

  // Unauthenticated / missing actor must be rejected
  await assert.rejects(
    () => executeModelTool("readInventoryAnalysis", "{}", { conversationId: convA, market, currentMessageId: randomUUID() }),
    ToolRejectedError,
  );
});

await test("B1-02 read-only agent loop chains multiple safe tools and blocks unauthorized writes", async () => {
  assert.equal(isReadOnlyAgentLoopEnabled({ DINAR_AI_AGENT_LOOP: "true", NODE_ENV: "development" }), true);
  assert.equal(isReadOnlyAgentLoopEnabled({ DINAR_AI_AGENT_LOOP: "true", NODE_ENV: "production" }), false, "production hard-off preserved");
  assert.equal(isReadOnlyAgentLoopEnabled({ DINAR_AI_AGENT_LOOP: "true", DINAR_DEPLOYMENT_ENV: "production" }), false, "production label hard-off preserved");

  const seller = await registerActor("LoopSeller");
  const market = await marketFor({ actor: { activeMarketId: "JO" } });
  const conv = await createConversation(seller.cookie);

  const outcome = await runBoundedReadOnlyLoop({
    planNext: async (hop) => {
      if (hop === 1) {
        return {
          kind: "TOOLS",
          calls: [
            { id: "t1", name: "readInventoryAnalysis", args: {} },
            { id: "t2", name: "searchBusinesses", args: { query: "موردين", kind: "COMPANY" } },
          ],
        };
      }
      return { kind: "FINAL", reply: "تم تحليل المخزون والبحث عن الموردين." };
    },
    executeReadOnlyTool: async (call) =>
      executeModelTool(call.name, JSON.stringify(call.args), {
        conversationId: conv,
        market,
        actorId: seller.id,
        currentMessageId: randomUUID(),
      }),
  });

  assert.equal(outcome.status, "COMPLETED");
  assert.equal(outcome.hops, 2);
  assert.equal(outcome.trace.length, 2);
  assert.ok(outcome.trace.every((t) => t.status === "OK"));

  // Write tool attempt must be hard-blocked before execution
  let executedUnsafe = false;
  const blocked = await runBoundedReadOnlyLoop({
    planNext: async () => ({
      kind: "TOOLS",
      calls: [{ id: "w1", name: "publishListing", args: {} }],
    }),
    executeReadOnlyTool: async () => {
      executedUnsafe = true;
      return {};
    },
  });
  assert.equal(blocked.status, "BLOCKED_WRITE_ATTEMPT");
  assert.equal(executedUnsafe, false);
  assert.deepEqual(blocked.blockedTools, ["publishListing"]);
});

await test("B1-03 general brain routing handles wholesale, 300-product seller, household, gift, and low-stock without regex hijack", async () => {
  const user = await registerActor("GeneralBuyer");
  const conv = await createConversation(user.cookie);

  const brainCases = [
    "أريد شراء 50 قطعة لمحلي بالجملة، ابحث عن موردين",
    "عندي 300 منتج وأريد بيعها بالجملة",
    "البالوعة لا تسحب الماء في المطبخ",
    "أريد هدية لأخي",
    "المخزون عندي بدأ ينفد",
  ];
  for (const msg of brainCases) {
    const turn = await sendTurn(user.cookie, conv, msg);
    assert.equal(turn.modelCalls, 1, `expected model brain to handle: ${msg}`);
  }
});

await test("B1-04 multi-step task plan executes supported steps and persists cancellation across turns", async () => {
  const user = await registerActor("PlanUser");
  const conv = await createConversation(user.cookie);

  // Compound request: search + policies -> executes step 1 and tracks taskPlan
  const first = await sendTurn(user.cookie, conv, "ابحث عن سماعات ثم اعرض لي الشروط");
  assert.ok(first.blocks.length >= 1, "step 1 produced a surface");

  const next = await sendTurn(user.cookie, conv, "التالي");
  assert.ok(next.body.includes("الشروط") || next.body.includes("سياس") || JSON.stringify(next.blocks).includes("POLICIES"), `step 2 executed: ${next.body}`);

  // Start another plan and cancel pending steps
  await sendTurn(user.cookie, conv, "ابحث عن لابتوب ثم افتح حسابي");
  const cancelled = await sendTurn(user.cookie, conv, "ألغ باقي الطلب");
  assert.ok(cancelled.body.includes("ألغيت"), `plan cancelled: ${cancelled.body}`);
});

after(async () => {
  server.close();
  await pool.end();
});
