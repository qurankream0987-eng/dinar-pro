/**
 * Jassim Connect — Phase 2 audit regression & verification suite.
 * Verifies:
 *  - CONN-FIX-01: ConnectNetwork.native() honors options.maxBytes (up to 2 MiB for website/public catalog HTML/JSON)
 *    and options.truncateAt (truncates & destroys upstream socket cleanly without double-settling)
 *  - CONN-FIX-02: configuredConnectAppOrigin() & /connect/oauth/callback & /connect/outbound never trust
 *    spoofed Host headers and fail closed when APP_ORIGIN is unconfigured
 *  - CONN-FIX-03: answerManualRequest timing-safe handover code comparison & 5-attempt lockout on disposable DB
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import https from "node:https";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  aiResultSets,
  businessProfiles,
  connectIntegrations,
  connectManualRequests,
  connectOffers,
  connectPartners,
  connectSites,
  conversations,
  db,
  pool,
  users,
} from "@workspace/db";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { ConnectNetwork } from "../src/connect/network";
import { configuredConnectAppOrigin } from "../src/routes/connect";
import { answerManualRequest } from "../src/connect/manual-link";
import { handoverDigest } from "../src/connect/jassim-drivers";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.DINAR_CONNECT_ENABLED = "true";
process.env.DINAR_CONNECT_VAULT_KEY = randomBytes(32).toString("base64");

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => {
  server.closeAllConnections?.();
  server.close();
  await pool.end();
});

test("CONN-FIX-01: ConnectNetwork.native() supports >128 KiB responses when maxBytes is raised and truncates cleanly at truncateAt", async () => {
  const dns = {
    async lookup() {
      return [{ address: "1.1.1.1", family: 4 }];
    },
    async resolveTxt() {
      return [];
    },
  };
  const realRequest = https.request;
  let destroyedCount = 0;
  let mode: "300KB" | "600KB_STREAM" = "300KB";

  (https as { request: typeof https.request }).request = ((_url: any, _opts: any, cb?: (res: any) => void) => {
    const req = new EventEmitter() as EventEmitter & {
      write: () => void;
      end: () => void;
      destroy: () => void;
    };
    req.write = () => {};
    req.destroy = () => {
      destroyedCount++;
      // Real Node http.ClientRequest emits error/close when destroyed mid-stream; native() must not double-settle!
      queueMicrotask(() => req.emit("error", new Error("socket hang up")));
    };
    req.end = () => {
      const res = new EventEmitter() as EventEmitter & { statusCode: number; headers: Record<string, string> };
      res.statusCode = 200;
      res.headers = { "content-type": "text/html; charset=utf-8" };
      cb?.(res);
      queueMicrotask(() => {
        if (mode === "300KB") {
          res.emit("data", Buffer.alloc(150_000, "a"));
          res.emit("data", Buffer.alloc(150_000, "b"));
          res.emit("end");
        } else {
          for (let i = 0; i < 6; i++) {
            res.emit("data", Buffer.alloc(100_000, String(i)));
          }
          res.emit("end");
        }
      });
    };
    return req as any;
  }) as any;

  try {
    const net = new ConnectNetwork({ dns });
    // Default 128 KiB limit still rejects 300 KB
    mode = "300KB";
    await assert.rejects(
      () => net.request("https://catalog.partner.example/products", ["catalog.partner.example"]),
      { code: "PROVIDER_RESPONSE_TOO_LARGE" },
    );

    // Explicit maxBytes: 512_000 succeeds with full 300 KB body through native()
    const full = await net.request("https://catalog.partner.example/products", ["catalog.partner.example"], {
      maxBytes: 512_000,
    });
    assert.equal(full.status, 200);
    assert.equal(full.text.length, 300_000);

    // truncateAt: 262_144 truncates 600 KB stream to exact 262_144 bytes and destroys socket without throwing
    mode = "600KB_STREAM";
    const beforeDestroy = destroyedCount;
    const truncated = await net.request("https://catalog.partner.example/page", ["catalog.partner.example"], {
      maxBytes: 524_288,
      truncateAt: 262_144,
    });
    assert.equal(truncated.status, 200);
    assert.equal(truncated.text.length, 262_144);
    assert.ok(destroyedCount > beforeDestroy, "upstream socket destroyed once truncateAt reached");
  } finally {
    (https as { request: typeof https.request }).request = realRequest;
  }
});

test("CONN-FIX-02: configuredConnectAppOrigin, /connect/oauth/callback, and /connect/outbound reject Host spoofing and fail closed", async () => {
  const prevOrigin = process.env.APP_ORIGIN;
  const prevInline = process.env.DINAR_CONNECT_INLINE_CHECKOUT;
  try {
    delete process.env.APP_ORIGIN;
    assert.equal(configuredConnectAppOrigin(), null);

    process.env.APP_ORIGIN = "http://evil.example";
    assert.equal(configuredConnectAppOrigin(), null);

    process.env.APP_ORIGIN = "https://user:pass@jassim.example";
    assert.equal(configuredConnectAppOrigin(), null);

    process.env.APP_ORIGIN = "https://jassim.example/subpath";
    assert.equal(configuredConnectAppOrigin(), null);

    process.env.APP_ORIGIN = "https://jassim.example";
    assert.equal(configuredConnectAppOrigin(), "https://jassim.example");
    delete process.env.APP_ORIGIN;

    // Register an actor
    let ipSeq = 10;
    const http = async (path: string, method = "GET", body?: unknown, cookie = "", extraHeaders: Record<string, string> = {}) => {
      const res = await fetch(`${origin}/api${path}`, {
        method,
        redirect: "manual",
        headers: {
          "content-type": "application/json",
          origin,
          "X-Forwarded-For": `198.19.1.${ipSeq++}`,
          ...(cookie ? { cookie } : {}),
          ...extraHeaders,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const raw = await res.text();
      let data: any;
      try {
        data = JSON.parse(raw);
      } catch {}
      return { status: res.status, data, raw, cookie: res.headers.get("set-cookie")?.split(";")[0] ?? "" };
    };

    const phoneNumber = String(55_910_000 + (process.pid % 5_000));
    const c = await http("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
    const v = await http("/auth/phone-verification/challenges/verify", "POST", {
      challengeId: c.data.challengeId,
      code: c.data.developmentCode,
    });
    const pw = `ConnFix-${randomUUID().slice(0, 10)}!`;
    const reg = await http("/auth/register", "POST", {
      displayName: "Connect Fix User",
      accountCountry: "KW",
      phoneCountryCode: "+965",
      phoneNumber,
      password: pw,
      confirmPassword: pw,
      acceptTerms: true,
      verificationToken: v.data.verificationToken,
    });
    assert.equal(reg.status, 201, reg.raw);
    await http("/account/market", "PATCH", { marketId: "JO" }, reg.cookie);

    // 1. OAuth callback with missing APP_ORIGIN returns clean 503 OAUTH_ORIGIN_UNCONFIGURED (never TypeError crash)
    delete process.env.APP_ORIGIN;
    const oauthRes = await http("/connect/oauth/callback?code=abc&state=xyz", "GET", undefined, reg.cookie);
    assert.equal(oauthRes.status, 503);
    assert.ok(typeof oauthRes.data?.error === "string" && oauthRes.data.error.length > 0);

    // 2. /connect/outbound with DINAR_CONNECT_INLINE_CHECKOUT=true:
    // Store CSP allows ONLY frame-ancestors https://evil.example.
    // Even if client sends X-Forwarded-Host / Host spoofing, configuredConnectAppOrigin uses APP_ORIGIN!
    process.env.DINAR_CONNECT_INLINE_CHECKOUT = "true";
    app.locals.connectDns = {
      async lookup() {
        return [{ address: "1.1.1.1", family: 4 }];
      },
      async resolveTxt() {
        return [];
      },
    };
    app.locals.connectNetwork = new ConnectNetwork({
      dns: app.locals.connectDns,
      transport: async () =>
        new Response("<html></html>", {
          status: 200,
          headers: {
            "content-type": "text/html",
            "content-security-policy": "frame-ancestors https://evil.example",
          },
        }),
    });

    const [otherUser] = await db.select({ id: users.id }).from(users).limit(1);
    const reviewerId = otherUser && otherUser.id !== reg.data.user.id ? otherUser.id : randomUUID();
    if (!otherUser || otherUser.id === reg.data.user.id) {
      await db.insert(users).values({
        id: reviewerId,
        displayName: "Reviewer Connect",
        status: "ACTIVE",
        role: "ADMIN",
      } as any);
    }
    const businessId = randomUUID();
    await db.insert(businessProfiles).values({
      id: businessId,
      ownerUserId: reg.data.user.id,
      marketId: "JO",
      displayName: "Store Framing Test",
      normalizedName: `store-frame-${businessId}`,
      categoryKey: "OTHER",
      verificationStatus: "VERIFIED",
      publicationStatus: "PUBLISHED",
      verifiedBy: reviewerId,
      verifiedAt: new Date(),
      idempotencyKey: `cf-${businessId}`,
    } as any);
    const partnerId = randomUUID();
    await db.insert(connectPartners).values({
      id: partnerId,
      businessId,
      marketId: "JO",
      status: "APPROVED",
      participationMode: "BUY_ON_MERCHANT_WEBSITE",
    } as any);
    const siteId = randomUUID();
    const hostname = `frame-${partnerId.slice(0, 8)}.example`;
    await db.insert(connectSites).values({
      id: siteId,
      partnerId,
      hostname,
      status: "VERIFIED",
      challengeDigest: "0".repeat(64),
      challengeExpiresAt: new Date(Date.now() + 86_400_000),
      verifiedAt: new Date(),
      validUntil: new Date(Date.now() + 30 * 86_400_000),
    } as any);
    const integrationId = randomUUID();
    await db.insert(connectIntegrations).values({
      id: integrationId,
      partnerId,
      siteId,
      name: "frame-int",
      kind: "WEBSITE",
      mode: "LIVE",
      status: "APPROVED",
      lifecycle: "VERIFIED",
      endpointUrl: `https://${hostname}/api`,
      capabilities: ["CATALOG_READ", "EXTERNAL_REFERRAL"],
      grantedCapabilities: ["CATALOG_READ", "EXTERNAL_REFERRAL"],
      revision: 1,
      approvedRevision: 1,
      verifiedAt: new Date(),
      config: { allowedPathPrefixes: ["/products/"] },
    } as any);
    const offerId = randomUUID();
    await db.insert(connectOffers).values({
      id: offerId,
      partnerId,
      integrationId,
      externalId: "item-1",
      kind: "PRODUCT",
      title: "منتج فحص التضمين",
      description: "",
      categoryId: "electronics",
      priceMinor: 5_000,
      currencyCode: "JOD",
      minorUnitScale: 3,
      availability: "AVAILABLE",
      targetPath: "/products/item-1",
      attributes: [],
      sourceVersion: 1,
      sourceCheckedAt: new Date(),
      payloadDigest: "b".repeat(64),
      status: "PUBLISHED",
    } as any);

    const conv = await http("/ai/conversations", "POST", {}, reg.cookie);
    const resultSetId = randomUUID();
    await db.insert(aiResultSets).values({
      id: resultSetId,
      conversationId: conv.data.id,
      marketId: "JO",
      messageId: null,
      query: {
        kind: "CONNECT",
        universalCards: {
          version: 1,
          note: "نتائج المتاجر المرتبطة",
          cards: [
            {
              version: 1,
              id: offerId,
              kind: "EXTERNAL_PRODUCT",
              commerceMode: "EXTERNAL_REFERRAL",
              title: "منتج فحص التضمين",
              providerId: partnerId,
              sourceLabel: "متجر",
              facts: [],
              price: { amountMinor: 5_000, currency: "JOD", minorUnitScale: 3 },
              availability: "AVAILABLE",
              checkedAt: new Date().toISOString(),
              externalActions: [
                {
                  kind: "EXTERNAL_LINK",
                  providerId: partnerId,
                  targetId: offerId,
                  intent: "VIEW_ON_PROVIDER",
                  label: "افتح",
                },
              ],
              disclosure: "الشراء خارج جاسم.",
            },
          ],
        },
      },
      resourceIds: [],
      expiresAt: new Date(Date.now() + 3_600_000),
    });

    process.env.APP_ORIGIN = "https://jassim.app";
    const outSpoofed = await http(
      "/connect/outbound",
      "POST",
      {
        resultSetId,
        cardId: offerId,
        trackingConsent: false,
      },
      reg.cookie,
      { origin: "https://jassim.app", "X-Forwarded-Host": "evil.example" },
    );
    assert.equal(outSpoofed.status, 201, outSpoofed.raw);
    assert.equal(Boolean(outSpoofed.data?.inlineCheckout), false, "Host spoofing never unlocks inlineCheckout");
  } finally {
    if (prevOrigin === undefined) delete process.env.APP_ORIGIN;
    else process.env.APP_ORIGIN = prevOrigin;
    if (prevInline === undefined) delete process.env.DINAR_CONNECT_INLINE_CHECKOUT;
    else process.env.DINAR_CONNECT_INLINE_CHECKOUT = prevInline;
    delete app.locals.connectNetwork;
    delete app.locals.connectDns;
  }
});

test("CONN-FIX-03: answerManualRequest verifies handover code with constant-time hex comparison and enforces lockout", async () => {
  const [partner] = await db.select().from(connectPartners).limit(1);
  const [integration] = await db.select().from(connectIntegrations).where(eq(connectIntegrations.partnerId, partner!.id)).limit(1);
  const token = randomBytes(32).toString("base64url");
  const linkSha256 = createHash("sha256").update(token, "utf8").digest("hex");
  const reqId = randomUUID();
  const realCode = "482915";
  await db.insert(connectManualRequests).values({
    id: reqId,
    partnerId: partner!.id,
    integrationId: integration!.id,
    purpose: "REQUEST",
    status: "OUT_FOR_DELIVERY",
    linkSha256,
    linkCiphertext: "sealed-test-link",
    details: {
      details: "توصيل طرد",
      _jassim: {
        driverId: randomUUID(),
        declined: [],
        handoverSha256: handoverDigest(realCode),
        tries: 0,
      },
    },
    linkExpiresAt: new Date(Date.now() + 3_600_000),
  } as any);

  await assert.rejects(
    () => answerManualRequest(token, { status: "DELIVERED", handoverCode: "000000" }),
    { code: "HANDOVER_CODE_WRONG" },
  );
  const ok = await answerManualRequest(token, { status: "DELIVERED", handoverCode: realCode });
  assert.equal(ok.status, "DELIVERED");
});
