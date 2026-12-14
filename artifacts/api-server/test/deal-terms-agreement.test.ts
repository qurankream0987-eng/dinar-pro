/**
 * P2 item 2 — consolidated deal agreement acceptance (owner approval 04/12). Real API, real
 * conversation runtime, a disposable loopback database. No payment provider, no network, no money:
 * the system under test records the terms both parties approved; payment stays direct between them.
 */
import "./listing-photo-shim"; // Stage 0: a Jassim-uploaded photo beside placeholder images
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db, dealTermsVersions, markets, orders, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";
// Contact-first release: this suite exercises the dormant cart/checkout module (owner decision 05/12).
process.env.BDINAR_COMMERCE_MODE = "CHECKOUT";
process.env.VITE_BDINAR_COMMERCE_MODE = "CHECKOUT"; // the web build offers the dormant cart too

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.DINAR_DEAL_PAYMENTS;

const { default: app } = await import("../src/app");
const { termsFromWords } = await import("../src/ai/deal-payment-turn");
const { cleanTermsText, diffTerms } = await import("../src/lib/deal-payments/terms");

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
after(async () => {
  server.close();
  await pool.end();
});
let ip = Math.floor(Math.random() * 20_000);
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.51.${(ip >> 8) & 255}.${ip++ & 255}` },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cache: response.headers.get("cache-control") ?? "", cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 51_600_000 + ((Date.now() + process.pid + 113) % 150_000);
let offset = 0;
type Actor = { id: string; cookie: string; name: string };
async function register(name: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Terms-${randomUUID().slice(0, 10)}!`;
  const registered = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id as string, cookie: registered.cookie, name };
}

await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const seller = await register("بائع الاتفاق");
const buyer = await register("مشتري الاتفاق");
const stranger = await register("طرف غريب");

const created = await request("/listings", "POST", {
  title: `كرسي مكتب ${randomUUID().slice(0, 4)}`, description: "منتج للاختبار فقط لا يباع", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان",
  attributes: {}, unitPrice: "40.000", inventoryMode: "LIMITED", availableQuantity: 20, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
}, seller.cookie);
assert.equal(created.status, 201, created.raw);
const listingId = created.data.id as string;
assert.equal((await request("/deal-payments/seller-methods", "PUT", { methods: [{ code: "CLIQ" }, { code: "CASH_IN_PERSON" }], replace: true }, seller.cookie)).status, 200);

async function order() {
  const res = await request("/orders", "POST", { listingId, quantity: 1, fulfilmentType: "PICKUP", idempotencyKey: `terms-${randomUUID()}` }, buyer.cookie);
  assert.equal(res.status, 201, res.raw);
  return res.data.id as string;
}
const card = (orderId: string, who: Actor) => request(`/orders/${orderId}/deal-card`, "GET", undefined, who.cookie);
const terms = (orderId: string, who: Actor, body: Record<string, unknown>) => request(`/orders/${orderId}/deal-card/terms`, "POST", body, who.cookie);
const choose = async (orderId: string, method = "CLIQ") => {
  const res = await request(`/orders/${orderId}/deal-card/actions`, "POST", { action: { type: "CHOOSE", method } }, buyer.cookie);
  assert.equal(res.status, 200, res.raw);
};
const versions = (orderId: string) => db.select().from(dealTermsVersions).where(eq(dealTermsVersions.orderId, orderId)).orderBy(dealTermsVersions.version);
/** Drizzle wraps the database error; the trigger or constraint message is on its cause. */
async function refusedByDb(work: Promise<unknown>, pattern: RegExp, message?: string) {
  await assert.rejects(work, (error: any) => pattern.test(`${error?.cause?.message ?? ""} ${error?.cause?.constraint ?? ""} ${error?.message ?? ""}`), message);
}
const line = (view: any, key: string) => view.current.lines.find((l: any) => l.key === key)?.value;

test("DT-01 no agreement before a payment method is agreed; strangers and guests are refused", async () => {
  const id = await order();
  const first = await card(id, buyer);
  assert.equal(first.status, 200, first.raw);
  assert.equal(first.data.terms.current, null);
  assert.deepEqual(first.data.terms.actions, []);
  assert.match(first.data.terms.hint, /بعد الاتفاق على طريقة الدفع/);
  const early = await terms(id, buyer, { type: "PROPOSE" });
  assert.equal(early.status, 409, early.raw);
  assert.equal(early.data.code, "TERMS_NEED_PAYMENT_METHOD");
  assert.equal((await terms(id, stranger, { type: "PROPOSE" })).status, 404, "a stranger cannot see that the order exists");
  assert.equal((await terms(id, { id: "", cookie: "", name: "" }, { type: "PROPOSE" })).status, 401);
  assert.equal((await versions(id)).length, 0, "nothing recorded");
});

test("DT-02 one consolidated version; each party, the preparer included, approves explicitly → AGREED only after both", async () => {
  const id = await order();
  await choose(id);
  const proposed = await terms(id, buyer, { type: "PROPOSE", place: "دوار الداخلية، عمّان", time: "الخميس 5 مساءً" });
  assert.equal(proposed.status, 200, proposed.raw);
  assert.match(proposed.cache, /no-store/);
  assert.match(proposed.data.message, /النسخة 1/);
  assert.match(proposed.data.message, /لم تُسجَّل أي موافقة بعد/);
  const view = proposed.data.card.terms;
  assert.equal(view.current.version, 1);
  assert.equal(view.current.status, "PROPOSED");
  assert.deepEqual(view.current.approvals, { buyer: false, seller: false }, "preparing is not approving");
  assert.deepEqual(view.current.awaiting, ["SELLER", "BUYER"]);
  assert.equal(line(view, "total"), "40.000 JOD");
  assert.equal(line(view, "place"), "دوار الداخلية، عمّان");
  assert.equal(line(view, "time"), "الخميس 5 مساءً");
  assert.match(line(view, "payment"), /كليك/);
  assert.ok(view.actions.includes("APPROVE_TERMS"), "the preparer approves with their own explicit action");

  const again = await terms(id, buyer, { type: "PROPOSE" });
  assert.match(again.data.message, /مطابق للتفاصيل/, "the same terms create no new version");
  assert.equal((await versions(id)).length, 1);

  const own = await terms(id, buyer, { type: "APPROVE", version: 1 });
  assert.equal(own.status, 200, own.raw);
  assert.match(own.data.message, /ليس نهائيًا بعد: بانتظار موافقة البائع/);
  assert.equal(own.data.card.terms.current.status, "PROPOSED");
  assert.deepEqual(own.data.card.terms.current.awaiting, ["SELLER"]);
  assert.ok(!own.data.card.terms.actions.includes("APPROVE_TERMS"));
  const sellerCard = await card(id, seller);
  assert.ok(sellerCard.data.terms.actions.includes("APPROVE_TERMS"));
  assert.deepEqual(sellerCard.data.terms.current.approvals, { buyer: true, seller: false }, "the seller sees each party's approval state");
  const approved = await terms(id, seller, { type: "APPROVE", version: 1 });
  assert.equal(approved.status, 200, approved.raw);
  assert.match(approved.data.message, /تم الاتفاق النهائي \(النسخة 1\) بموافقة الطرفين/);
  assert.match(approved.data.message, /لا يستلم جاسم أي مبلغ/);
  assert.equal(approved.data.card.terms.current.status, "AGREED");
  assert.ok(approved.data.card.terms.current.agreedAt);
  assert.equal(approved.data.card.payment.platformVerified, false, "agreeing terms verifies no payment");
  assert.match(approved.data.card.terms.notice, /لا يستلم جاسم الأموال/);
  const repeat = await terms(id, seller, { type: "APPROVE" });
  assert.match(repeat.data.message, /سبق أن وافقت/);
  const [row] = await versions(id);
  assert.ok(row!.buyerApprovedAt && row!.sellerApprovedAt);
  assert.equal(row!.status, "AGREED");
});

test("DT-03 a material change is a new version: old one SUPERSEDED, approvals reset, server diff, stale approval refused", async () => {
  const id = await order();
  await choose(id);
  await terms(id, buyer, { type: "PROPOSE", place: "خلدا", time: "السبت" });
  await terms(id, buyer, { type: "APPROVE" });
  assert.equal((await terms(id, seller, { type: "APPROVE" })).data.card.terms.current.status, "AGREED");
  const changed = await terms(id, seller, { type: "PROPOSE", place: "مول تاج" });
  assert.equal(changed.status, 200, changed.raw);
  assert.match(changed.data.message, /النسخة 2/);
  assert.match(changed.data.message, /مكان التسليم: خلدا ← مول تاج/);
  const view = changed.data.card.terms;
  assert.equal(view.current.version, 2);
  assert.deepEqual(view.current.approvals, { buyer: false, seller: false }, "both earlier approvals lose effect on the new version");
  assert.equal(line(view, "time"), "السبت", "an unrestated time carries over");
  assert.equal(view.previousVersion, 1);
  assert.deepEqual(view.changes, [{ key: "place", label: "مكان التسليم", before: "خلدا", after: "مول تاج" }]);
  const [v1, v2] = await versions(id);
  assert.equal(v1!.status, "SUPERSEDED");
  assert.ok(v1!.closedAt);
  assert.equal(v2!.supersedesId, v1!.id);
  const stale = await terms(id, buyer, { type: "APPROVE", version: 1 });
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, "TERMS_VERSION_CHANGED");
  const ok = await terms(id, buyer, { type: "APPROVE", version: 2 });
  assert.equal(ok.data.card.terms.current.status, "PROPOSED", "one approval is never enough");
  assert.equal((await terms(id, seller, { type: "APPROVE", version: 2 })).data.card.terms.current.status, "AGREED");
});

test("DT-04 records changed after a version: shown outdated, approval refused, a new version carries the diff", async () => {
  const id = await order();
  await choose(id);
  await terms(id, buyer, { type: "PROPOSE", place: "خلدا" });
  // Order money is immutable (snapshot trigger); the material change is the buyer switching the agreed method.
  await assert.rejects(db.update(orders).set({ subtotalMinor: sql`${orders.subtotalMinor} + 5000` }).where(eq(orders.id, id)), "an order's money never changes under an agreement");
  await choose(id, "CASH_IN_PERSON");
  const view = (await card(id, seller)).data.terms;
  assert.equal(view.current.outdated, true);
  assert.match(view.current.statusLabel, /يلزم إصدار نسخة جديدة/);
  assert.ok(!view.actions.includes("APPROVE_TERMS"));
  const refused = await terms(id, seller, { type: "APPROVE" });
  assert.equal(refused.status, 409);
  assert.equal(refused.data.code, "TERMS_OUTDATED");
  if (!view.actions.includes("PROPOSE_TERMS")) {
    // The switch waits for the seller: no new agreement until the new method is agreed.
    assert.match(view.hint, /بعد اتفاقكما على الطريقة الجديدة/);
    assert.equal((await terms(id, seller, { type: "PROPOSE" })).data.code, "TERMS_NEED_PAYMENT_METHOD");
    const accepted = await request(`/orders/${id}/deal-card/actions`, "POST", { action: { type: "RESPOND", accept: true } }, seller.cookie);
    assert.equal(accepted.status, 200, accepted.raw);
  }
  const next = await terms(id, seller, { type: "PROPOSE" });
  const diff = next.data.card.terms.changes;
  assert.deepEqual(diff.map((c: any) => c.key), ["payment"]);
  assert.match(diff[0].before, /كليك/);
  assert.notEqual(diff[0].after, diff[0].before);
  assert.deepEqual(next.data.card.terms.current.approvals, { buyer: false, seller: false });
});

test("DT-05 the database keeps every version: terms never rewritten, rows never deleted, closed versions final", async () => {
  const id = await order();
  await choose(id);
  await terms(id, buyer, { type: "PROPOSE", place: "خلدا" });
  await terms(id, buyer, { type: "PROPOSE", place: "الصويفية" });
  const [v1, v2] = await versions(id);
  await refusedByDb(db.update(dealTermsVersions).set({ terms: { total: "1.000" } }).where(eq(dealTermsVersions.id, v2!.id)), /never change/);
  await refusedByDb(db.delete(dealTermsVersions).where(eq(dealTermsVersions.id, v2!.id)), /never deleted/);
  await refusedByDb(db.update(dealTermsVersions).set({ status: "PROPOSED", closedAt: null }).where(eq(dealTermsVersions.id, v1!.id)), /final/);
  await refusedByDb(db.update(dealTermsVersions).set({ status: "AGREED" }).where(eq(dealTermsVersions.id, v2!.id)), /agreed_consistent/, "AGREED without both approvals is refused by the database");
  await refusedByDb(db.insert(dealTermsVersions).values({ ...v2!, id: randomUUID(), version: 3, status: "PROPOSED", supersedesId: null }), /one_open_per_order/, "one open version per order");
});

test("DT-06 no phone, account or IBAN numbers in the agreement text; closed order cancels an open proposal", async () => {
  assert.throws(() => cleanTermsText("اتصل على 0791234567", "place"), /لا تكتب أرقام/);
  assert.throws(() => cleanTermsText("٠٧٩١٢٣٤٥٦٧", "time"), /لا تكتب أرقام/);
  assert.throws(() => cleanTermsText("JO71CBJO0000000000001234567890", "place"), /لا تكتب أرقام/);
  assert.equal(cleanTermsText("  الخميس   الساعة 5 ", "time"), "الخميس الساعة 5");
  assert.deepEqual(diffTerms(
    { items: [], total: "1", currency: "JOD", handoverMethod: null, paymentMethod: null, place: null, time: null },
    { items: [], total: "1", currency: "JOD", handoverMethod: null, paymentMethod: null, place: null, time: null },
  ), []);
  const id = await order();
  await choose(id);
  const bad = await terms(id, buyer, { type: "PROPOSE", place: "رقمي 0791234567" });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.code, "TERMS_SENSITIVE_NUMBER");
  assert.equal((await versions(id)).length, 0);
  await terms(id, buyer, { type: "PROPOSE", place: "خلدا" });
  await db.update(orders).set({ status: "CANCELLED" }).where(eq(orders.id, id));
  const closed = (await card(id, buyer)).data.terms;
  assert.equal(closed.current.status, "CANCELLED");
  assert.deepEqual(closed.actions, []);
  const late = await terms(id, seller, { type: "PROPOSE" });
  assert.equal(late.data.code, "TERMS_ORDER_CLOSED");
});

async function conversation(who: Actor) {
  const res = await request("/ai/conversations", "POST", {}, who.cookie);
  assert.equal(res.status, 201, res.raw);
  const conversationId = res.data.conversation?.id ?? res.data.id;
  return async (message: string) => {
    const r = await fetch(`${base}/ai/conversations/${conversationId}/turns`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: who.cookie }, body: JSON.stringify({ message }) });
    const raw = await r.text();
    const complete = raw.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5))).find((e) => e.type === "complete");
    assert.ok(complete, `${message}: ${raw.slice(0, 400)}`);
    const payload = complete.assistantMessage.blocks[0]?.payload ?? {};
    return { body: complete.assistantMessage.body as string, payload, deal: payload.dealCard };
  };
}

test("DT-07 conversation: the buyer prepares the agreement in their own words, the seller approves it by reference", async () => {
  assert.deepEqual(termsFromWords("جهز الاتفاق النهائي، مكان التسليم: دوار الداخلية وموعد التسليم الخميس 5 مساءً a1b2c3d4"), { place: "دوار الداخلية", time: "الخميس 5 مساءً" });
  const id = await order();
  await choose(id);
  const reference = id.replace(/-/g, "").slice(0, 8);
  const b = await conversation(buyer);
  const prepared = await b(`جهز الاتفاق النهائي مكان التسليم دوار الداخلية وموعد التسليم الخميس 5 مساءً ${reference}`);
  assert.equal(prepared.payload.surface, "DEAL_CARD", prepared.body);
  assert.match(prepared.body, /جهّزت الاتفاق النهائي \(النسخة 1\)/);
  assert.equal(line(prepared.deal.terms, "place"), "دوار الداخلية");
  assert.equal(line(prepared.deal.terms, "time"), "الخميس 5 مساءً");
  assert.deepEqual(prepared.deal.terms.current.approvals, { buyer: false, seller: false });
  const own = await b("أوافق على الاتفاق");
  assert.match(own.body, /ليس نهائيًا بعد/, own.body);
  const s = await conversation(seller);
  const approved = await s(`أوافق على الاتفاق ${reference}`);
  assert.match(approved.body, /تم الاتفاق النهائي \(النسخة 1\) بموافقة الطرفين/, approved.body);
  assert.equal(approved.deal.terms.current.status, "AGREED");
  const outsider = await conversation(stranger);
  const probe = await outsider(`أوافق على الاتفاق ${reference}`);
  assert.notEqual(probe.payload.surface, "DEAL_CARD", "a stranger's words touch no one's agreement");
  assert.equal((await versions(id)).length, 1);
});

test("DT-08 one party can never make the agreement final: repeated, concurrent or forged single approvals stay PROPOSED", async () => {
  const id = await order();
  await choose(id);
  await terms(id, seller, { type: "PROPOSE", place: "خلدا" });
  // The preparer approves, then repeats, then fires approvals concurrently.
  const results = await Promise.all([1, 2, 3].map(() => terms(id, seller, { type: "APPROVE" })));
  assert.ok(results.every((r) => r.status === 200), results.map((r) => r.raw).join("|"));
  assert.equal((await terms(id, seller, { type: "APPROVE", version: 1 })).data.message.match(/سبق أن وافقت/)?.length, 1);
  const [row] = await versions(id);
  assert.equal(row!.status, "PROPOSED");
  assert.ok(row!.sellerApprovedAt && !row!.buyerApprovedAt);
  // A stranger cannot add the missing approval.
  assert.equal((await terms(id, stranger, { type: "APPROVE", version: 1 })).status, 404);
  assert.equal((await versions(id))[0]!.status, "PROPOSED");
  // The database itself refuses AGREED with a single approval.
  await refusedByDb(db.update(dealTermsVersions).set({ status: "AGREED" }).where(eq(dealTermsVersions.id, row!.id)), /agreed_consistent/);
  // The other party's approval of the same version is the only way to AGREED.
  const final = await terms(id, buyer, { type: "APPROVE", version: 1 });
  assert.equal(final.data.card.terms.current.status, "AGREED");
  assert.deepEqual(final.data.card.terms.current.awaiting, []);
});
