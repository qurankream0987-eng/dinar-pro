/**
 * Store card (DINAR_CONNECT_STORE_CARD): «اشترِ من الموقع» on a Connect result opens that store as one card
 * in the chat (its name, its logo, its products), and each product's button opens its page on the store's
 * own site through the existing outbound capability. Disposable local PostgreSQL only; the store is an
 * in-process stub; no model.
 *
 *  SC-01 pure: the words that open a store card; the store's own name and logo from its home page head.
 *  SC-02 a listed public store: search results carry the flag; «اشترِ من الموقع رقم 1» answers with the
 *        store card (chosen product first, logo served while the store is shown); its button opens the
 *        product page on the store's domain; a hidden store opens nothing; the flag off changes nothing.
 */
import { localObjectStorage } from "./local-object-storage";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { connectPublicCatalogs, db, pool, users } from "@workspace/db";
import app from "../src/app";
import { ConnectNetwork } from "../src/connect/network";
import { identityFromHtml, parseStoreRequest, setStoreIdentityNetworkForTests } from "../src/connect/store-card";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
type Actor = { id: string; cookie: string };
async function call(path: string, actor?: Actor, body?: unknown, redirect: RequestRedirect = "follow") {
  const response = await fetch(base + path, {
    method: body === undefined ? "GET" : "POST",
    redirect,
    headers: { "content-type": "application/json", ...(actor ? { cookie: actor.cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: any;
  try { data = JSON.parse(text); } catch { data = text; }
  return { response, data, text };
}
async function register(label: string): Promise<Actor> {
  const password = "connect-store-card-1";
  const r = await call("/auth/register", undefined, {
    displayName: label, phoneCountryCode: "+962", phoneNumber: `79${Math.floor(Math.random() * 1e7).toString().padStart(7, "0")}`,
    accountCountry: "JO", password, confirmPassword: password, acceptTerms: true,
  });
  assert.equal(r.response.status, 201, r.text);
  return { id: r.data.user.id, cookie: r.response.headers.getSetCookie().find((x) => x.startsWith("bdinar_session="))!.split(";")[0]! };
}
const chat = async (actor: Actor) => {
  const conversation = await call("/ai/conversations", actor, {});
  return async (message: string) => {
    const turn = await call(`/ai/conversations/${conversation.data.id}/turns`, actor, { message, clientMessageId: randomUUID() });
    const done = turn.text.split("\n").filter((line) => line.startsWith("data: ")).map((line) => JSON.parse(line.slice(6))).find((event) => event.type === "complete");
    const blocks = (done?.assistantMessage?.blocks ?? []) as any[];
    return { payload: blocks.find((b) => b.payload?.universalCards)?.payload, body: String(done?.assistantMessage?.body ?? ""), text: turn.text };
  };
};

await test("SC-01 pure: the store card words, and the store's own name and logo", () => {
  assert.equal(parseStoreRequest("اشترِ من الموقع رقم 2"), 2);
  assert.equal(parseStoreRequest("اشتر من موقع المتجر رقم 1"), 1);
  assert.equal(parseStoreRequest("اعرض متجر الثاني"), 2);
  assert.equal(parseStoreRequest("افتح المتجر رقم ٣"), 3);
  assert.equal(parseStoreRequest("اشترِ من الموقع"), undefined, "no position, no card");
  assert.equal(parseStoreRequest("ابحث عن حقيبة من الموقع رقم 2"), undefined);
  assert.equal(parseStoreRequest("اختر رقم 2"), undefined, "a pick stays a pick");

  const host = "shop.example";
  const html = `<html><head><title>Old Title | Home</title><meta property="og:site_name" content="متجر الحقائب &amp; الأحذية"><link rel="icon" href="/favicon.ico"><link href="/logo-180.png" rel="apple-touch-icon"></head></html>`;
  assert.deepEqual(identityFromHtml(html, host), { name: "متجر الحقائب & الأحذية", logoUrl: "https://shop.example/logo-180.png" });
  assert.deepEqual(identityFromHtml(`<title>Toptrend | الرئيسية</title><link rel="icon" type="image/png" href="https://cdn.example/i.png">`, host), { name: "Toptrend", logoUrl: "https://cdn.example/i.png" });
  assert.deepEqual(identityFromHtml(`<script type="application/ld+json">{"@type":"Organization","logo":{"@type":"ImageObject","url":"/brand.webp"}}</script>`, host), { logoUrl: "https://shop.example/brand.webp" });
  assert.deepEqual(identityFromHtml(`<link rel="icon" href="/favicon.svg"><link rel="icon" href="http://169.254.169.254/x.png">`, host), {}, "no svg, no plain http to another host");
});

await test("SC-02 a listed public store opens as one store card; its button opens the product page on the store's own site", async () => {
  const keys = ["DINAR_CONNECT_PUBLIC_PREVIEW", "DINAR_CONNECT_STORE_CARD"] as const;
  const previous = keys.map((key) => process.env[key]);
  const buyer = await register("مشتري بطاقة المتجر");
  const owner = await register("صاحب متجر عام");
  const reviewer = await register("مراجع المتاجر");
  await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, reviewer.id));
  const host = `bags-${randomUUID().slice(0, 8)}.shop.example`;
  const word = `حقيبه${randomUUID().replace(/[^a-f]/g, "").slice(0, 5)}`;
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d4944415478da63f8ffff3f0005fe02fea7d6a4c50000000049454e44ae426082", "hex");
  const dns = { async lookup() { return [{ address: "1.1.1.1", family: 4 }]; }, async resolveTxt() { return []; } };
  const network = new ConnectNetwork({
    dns: dns as never,
    transport: async (request) => {
      const url = new URL(request.url);
      if (url.hostname !== host) return new Response("", { status: 404 });
      if (url.pathname === "/") return new Response(`<html><head><meta property="og:site_name" content="حقائب التجربة"><link rel="apple-touch-icon" href="/logo.png"></head></html>`, { headers: { "content-type": "text/html" } });
      if (url.pathname === "/logo.png") return new Response(png, { headers: { "content-type": "image/png" } });
      return new Response("", { status: 404 });
    },
  });
  const catalogId = randomUUID();
  const item = (title: string, path: string, amountMinor: number) => ({ title, description: "", kind: "PRODUCT" as const, targetPath: path, price: { amountMinor, currency: "JOD", minorUnitScale: 3 }, availability: "AVAILABLE" as const });
  const items = [item(`${word} جلد`, "/products/leather", 25_000), item(`${word} قماش`, "/products/cloth", 12_500), item("محفظة صغيرة", "/products/wallet", 7_000)];
  try {
    for (const key of keys) process.env[key] = "true";
    setStoreIdentityNetworkForTests(network);
    app.locals.connectDns = dns;
    app.locals.connectNetwork = network;
    await db.insert(connectPublicCatalogs).values({
      id: catalogId, ownerUserId: owner.id, marketId: "JO", hostname: host, pageUrl: `https://${host}/collections/all`, status: "LISTED",
      items, itemCount: items.length, snapshotDigest: "a".repeat(64), observedAt: new Date(), reviewedBy: reviewer.id, reviewedAt: new Date(),
    });

    const say = await chat(buyer);
    const found = await say(`ابحث لدى الشركاء عن ${word}`);
    assert.equal(found.payload?.connectStoreCard, true, found.text.slice(0, 600));
    const results = found.payload.universalCards.cards.filter((card: any) => card.sourceLabel.startsWith(host));
    assert.equal(results.length, 2);
    const position = found.payload.universalCards.cards.findIndex((card: any) => card.title === `${word} قماش`) + 1;
    assert.ok(position > 0);

    const opened = await say(`اشترِ من الموقع رقم ${position}`);
    assert.equal(opened.payload?.connectStoreView, true, opened.text.slice(0, 600));
    const surface = opened.payload.displaySurface;
    const header = surface.sections.find((section: any) => section.type === "header");
    assert.equal(header.title, "حقائب التجربة", "the store's own name");
    assert.equal(header.source, host);
    const gallery = surface.sections.find((section: any) => section.type === "gallery");
    assert.equal(gallery.items[0].src, `/api/connect/store-logo/public/${catalogId}`);
    const list = surface.sections.find((section: any) => section.type === "options");
    assert.equal(list.items.length, 3, "every shown product of the store, not only the search matches");
    assert.equal(list.items[0].title, `${word} قماش`, "the chosen product first");
    assert.equal(list.items[0].highlighted, true);
    assert.equal(list.items[0].actions[0].kind, "EXTERNAL_LINK");
    assert.equal(list.items[0].actions[0].emphasis, "PRIMARY");
    assert.match(surface.sections.find((section: any) => section.type === "notice").text, /الشراء والدفع على موقع المتجر نفسه/u);
    assert.match(opened.body, /جاسم لا يتم الشراء عنك/u);

    // The logo, through Jassim's server only while the store is shown.
    const logo = await fetch(base.replace(/\/api$/, "") + gallery.items[0].src);
    assert.equal(logo.status, 200);
    assert.equal(logo.headers.get("content-type"), "image/png");

    // The chosen product's button: the product page on the store's own domain, re-checked at open time.
    const action = list.items[0].actions[0];
    const outbound = await call("/connect/outbound", buyer, { resultSetId: action.resultSetId, cardId: action.cardId, trackingConsent: false });
    assert.equal(outbound.response.status, 201, outbound.text);
    assert.equal(outbound.data.internalOrderCreated, false);
    const go = await fetch(base.replace(/\/api$/, "") + outbound.data.openPath, { headers: { cookie: buyer.cookie }, redirect: "manual" });
    assert.equal(go.status, 303);
    assert.equal(go.headers.get("location"), `https://${host}/products/cloth`);
    // Another person cannot use this card's result set.
    assert.equal((await call("/connect/outbound", owner, { resultSetId: action.resultSetId, cardId: action.cardId, trackingConsent: false })).response.status, 404);

    // A position the results do not have is told so, and nothing opens.
    const missing = await say("اشترِ من الموقع رقم 9");
    assert.equal(missing.payload, undefined);
    assert.match(missing.body, /لا يوجد عرض رقم 9/u);

    // Hidden store: no card, no logo.
    await db.update(connectPublicCatalogs).set({ status: "HIDDEN" }).where(eq(connectPublicCatalogs.id, catalogId));
    const hidden = await say("اشترِ من الموقع رقم 1");
    assert.equal(hidden.payload, undefined);
    assert.match(hidden.body, /لم يعد معروضًا/u);
    assert.equal((await fetch(base.replace(/\/api$/, "") + gallery.items[0].src)).status, 404);
    await db.update(connectPublicCatalogs).set({ status: "LISTED" }).where(eq(connectPublicCatalogs.id, catalogId));

    // Flag off: the search has no store button, and the words are not a store card.
    delete process.env.DINAR_CONNECT_STORE_CARD;
    const plain = await (await chat(buyer))(`ابحث لدى الشركاء عن ${word}`);
    assert.ok(plain.payload?.universalCards, plain.text.slice(0, 400));
    assert.equal(plain.payload.connectStoreCard, undefined);
    assert.equal((await fetch(base.replace(/\/api$/, "") + gallery.items[0].src)).status, 404);
  } finally {
    keys.forEach((key, index) => { if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index]; });
    setStoreIdentityNetworkForTests(undefined);
    delete app.locals.connectNetwork;
    await db.delete(connectPublicCatalogs).where(eq(connectPublicCatalogs.id, catalogId));
  }
});
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await localObjectStorage?.close();
  await pool.end();
});
