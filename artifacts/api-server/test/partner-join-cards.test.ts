/**
 * Item 5, the partners' portal as cards in the chat (DINAR_PARTNER_JOIN_CARD + DINAR_PARTNER_REGISTRY).
 * Disposable local PostgreSQL only; no provider, no network, no model.
 *
 *  PJ-01 pure: join phrases (company, Jassim's drivers, independent driver, passenger transport) and the
 *        partner's own phrases; the phrases other flows own stay theirs; the card buttons land on them.
 *  PJ-02 in the conversation: «أنا شركة توصيل بدي أربط نفسي» opens the join card; a guest gets it with no
 *        button; with the flag off the phrase goes on to the existing flows.
 *  PJ-03 a company in Jassim's drivers system: «ملف شراكتي», areas, order types, passenger transport
 *        declared and pending (hidden), then verified by an admin from the chat queue.
 *  PJ-04 the admin lists a brand with its official address; «شركاء جاسم» shows it as listed, sent to its
 *        own channel; a non-admin's «أدرج شريك» is not answered by the registry.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { db, driverProfiles, partnerRegistryEntries, pool, users } from "@workspace/db";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { directorySurface, executePartnerRegistryTurn, joinSurface, partnerIntentOf } from "../src/ai/partner-registry-turn";
import { isDriverOnboardingIntent } from "../src/ai/driver-turn";
import { connectServiceIntent } from "../src/ai/connect-merchant-turn";
import { driverPartnerView } from "../src/connect/partner-registry";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
process.env.DINAR_CONNECT_ENABLED = "true";
process.env.DINAR_PARTNER_REGISTRY = "true";
process.env.DINAR_PARTNER_JOIN_CARD = "true";
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((r) => server.once("listening", r));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
let ipn = Math.floor(Math.random() * 30_000);
async function request(p: string, method = "GET", body?: unknown, cookie = "") {
  const r = await fetch(base + p, {
    method,
    headers: { "content-type": "application/json", origin: new URL(base).origin, "X-Forwarded-For": `198.18.${(ipn >> 8) & 255}.${ipn++ & 255}`, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await r.text();
  let data: any;
  try {
    data = JSON.parse(raw);
  } catch {}
  return { status: r.status, data, raw, cookie: r.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
type Actor = { id: string; cookie: string };
const phoneBase = 55_740_000 + ((Date.now() + process.pid) % 9_000);
let offset = 0;
async function account(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const s = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const v = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: s.data.challengeId, code: s.data.developmentCode });
  const password = `Pj-${randomUUID().slice(0, 12)}!`;
  const c = await request("/auth/register", "POST", {
    displayName: `PJ ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: v.data.verificationToken,
  });
  assert.equal(c.status, 201, c.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, c.cookie)).status, 200);
  return { id: c.data.user.id, cookie: c.cookie };
}
async function turn(actor: Actor, message: string) {
  const created = await request("/ai/conversations", "POST", {}, actor.cookie);
  const response = await fetch(`${base}/ai/conversations/${created.data.id}/turns`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie: actor.cookie, origin: new URL(base).origin },
    body: JSON.stringify({ message, clientMessageId: randomUUID() }),
  });
  return response.text();
}
const market = { id: "JO" } as any;
const direct = (actorId: string | undefined, message: string) => executePartnerRegistryTurn({ actorId, market, message });

await test("PJ-01 pure: join phrases, own phrases, and the phrases other flows keep", () => {
  for (const phrase of ["أنا شركة توصيل بدي أربط نفسي", "عندي شركة شحن وأريد أن أنضم لجاسم", "بدي انضم لسائقي جاسم", "أريد الانضمام إلى شبكة شركاء جاسم".replace("الانضمام إلى", "أنضم إلى"), "أنا شركة نقل ركاب بدي أنضم"]) {
    assert.equal(partnerIntentOf(phrase)?.kind, "JOIN", phrase);
  }
  assert.deepEqual(partnerIntentOf("أنا سائق مستقل بدي انضم"), { kind: "JOIN", driver: true, ride: false });
  assert.equal((partnerIntentOf("أنا شركة نقل ركاب بدي أنضم") as any).ride, true);
  for (const phrase of ["سجّل شركة توصيل باسم السهم في عمان", "خدمات شركتي", "ابحث عن شركة توصيل", "وصلني من عمان الى الزرقاء", "سجلني سائق", "شركة توصيل"]) {
    assert.equal(partnerIntentOf(phrase), undefined, phrase);
  }
  // The join card's buttons are phrases the existing flows answer, and never this card again.
  assert.equal(connectServiceIntent("خدمات شركتي"), true);
  assert.equal(isDriverOnboardingIntent("سجلني سائق"), true);
  assert.equal(partnerIntentOf("سجّل شركة توصيل"), undefined);

  assert.equal(partnerIntentOf("ملف شراكتي")?.kind, "MINE");
  assert.deepEqual(partnerIntentOf("مناطق شراكتي: عمان، الزرقاء"), { kind: "AREAS", text: "عمان، الزرقاء" });
  assert.equal(partnerIntentOf("أنواع طلباتي: طعام، طرود")?.kind, "ORDER_TYPES");
  assert.deepEqual(partnerIntentOf("الإلغاء: مجاني قبل الاستلام"), { kind: "POLICY", field: "cancellation", text: "مجاني قبل الاستلام" });
  assert.deepEqual(partnerIntentOf("نقل الركاب: ترخيص 12345 تأمين INS-678"), { kind: "RIDE", licenceRef: "12345", insuranceRef: "INS-678" });
  assert.deepEqual(partnerIntentOf("نقل الركاب: ترخيص 12345"), { kind: "RIDE_INCOMPLETE" });
  assert.equal(partnerIntentOf("شركاء جاسم للتوصيل")?.kind, "DIRECTORY");
  assert.deepEqual(partnerIntentOf("أدرج شريك طلبات https://www.example-talabat.test/jo توصيل طعام"), { kind: "LIST_BRAND", name: "طلبات", url: "https://www.example-talabat.test/jo", rest: "توصيل طعام" });
  assert.equal(partnerIntentOf("نقل الركاب بانتظار الاعتماد")?.kind, "RIDE_QUEUE");

  const guestCard = joinSurface({ driver: false, ride: true, guest: true });
  assert.ok(!guestCard.sections.some((section) => section.type === "actions"), "a guest gets no button that would act");
  assert.match(JSON.stringify(guestCard), /الترخيص والتأمين/u);
  const companyCard = joinSurface({ driver: false, ride: false, guest: false });
  assert.deepEqual((companyCard.sections.find((section) => section.type === "actions") as any).items.map((item: any) => item.message), ["خدمات شركتي", "سجّل شركة توصيل"]);
  assert.match(JSON.stringify(directorySurface([])), /شركاء جاسم/u);
});

const company = await account("company");
const admin = await account("admin");
const stranger = await account("stranger");
await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin.id));

await test("PJ-02 the join card in the conversation, and nothing with the flag off", async () => {
  const card = await turn(company, "أنا شركة توصيل بدي أربط نفسي");
  assert.match(card, /partner-join/u, card.slice(0, 800));
  assert.match(card, /انضم لسائقي جاسم/u);
  const guest = await direct(undefined, "بدي انضم لسائقي جاسم");
  assert.equal(guest?.tool, "partnerRegistry");
  assert.match(guest!.result.prompt as string, /سجّل حسابًا/u);
  process.env.DINAR_PARTNER_JOIN_CARD = "false";
  assert.equal(await direct(company.id, "أنا شركة توصيل بدي أربط نفسي"), null);
  const off = await turn(company, "أنا شركة توصيل بدي أربط نفسي");
  assert.doesNotMatch(off, /partner-join/u);
  process.env.DINAR_PARTNER_JOIN_CARD = "true";
});

await test("PJ-03 a company in Jassim's drivers system keeps its registry card in the chat", async () => {
  assert.match((await direct(company.id, "ملف شراكتي"))!.result.prompt as string, /لا يوجد لك نشاط شريك/u);
  const driverId = randomUUID();
  await db.insert(driverProfiles).values({ id: driverId, userId: company.id, marketId: "JO", status: "APPROVED", companyName: "السهم للتوصيل", serviceCity: "عمان" } as any);
  const mine = await turn(company, "ملف شراكتي");
  assert.match(mine, /partner-profile/u, mine.slice(0, 800));
  assert.match(mine, /تشغيلي/u);
  assert.match(mine, /تأكيد يدوي برابط/u);
  await direct(company.id, "مناطق شراكتي: عمان، الزرقاء");
  await direct(company.id, "أنواع طلباتي: طرود ومستندات");
  const view = await driverPartnerView(driverId);
  assert.deepEqual(view?.areas, ["عمان", "الزرقاء"]);
  assert.deepEqual(view?.orderTypes, ["DOCUMENTS", "PARCELS"]);
  // Another account's words change nothing of this company.
  assert.match((await direct(stranger.id, "مناطق شراكتي: العقبة"))!.result.prompt as string, /لا يوجد لك نشاط شريك/u);
  assert.deepEqual((await driverPartnerView(driverId))?.areas, ["عمان", "الزرقاء"]);

  assert.match((await direct(company.id, "نقل الركاب: ترخيص 12345"))!.result.prompt as string, /رقم الترخيص ورقم وثيقة التأمين/u);
  const declared = await direct(company.id, "نقل الركاب: ترخيص LIC-12345 تأمين INS-678");
  assert.match(declared!.result.prompt as string, /بانتظار مراجعة الإدارة/u);
  assert.equal((await driverPartnerView(driverId))?.ride.offeredToCustomers, false);
  // A non-admin gets no queue; the admin gets it with the decision buttons, and decides.
  assert.equal(await direct(company.id, "نقل الركاب بانتظار الاعتماد"), null);
  const queue = await direct(admin.id, "نقل الركاب بانتظار الاعتماد");
  const [entry] = await db.select({ id: partnerRegistryEntries.id }).from(partnerRegistryEntries).where(eq(partnerRegistryEntries.driverProfileId, driverId));
  assert.match(queue!.result.prompt as string, /LIC-12345/u);
  assert.ok(((queue!.result as any).advice.options as { message: string }[]).some((option) => option.message === `اعتمد نقل الركاب ${entry!.id}`));
  assert.equal(await direct(company.id, `اعتمد نقل الركاب ${entry!.id}`), null, "only an admin decides");
  assert.match((await direct(admin.id, `اعتمد نقل الركاب ${entry!.id}`))!.result.prompt as string, /اعتُمد/u);
  assert.equal((await driverPartnerView(driverId))?.ride.offeredToCustomers, true);
});

await test("PJ-04 listed brands by the admin, and the directory anyone can ask for", async () => {
  assert.equal(await direct(company.id, "أدرج شريك طلبات https://www.example-talabat.test/jo توصيل طعام"), null);
  assert.match((await direct(admin.id, "أدرج شريك طلبات https://www.example-talabat.test/jo?x=1 توصيل"))!.result.prompt as string, /https بلا معاملات/u);
  const listed = await direct(admin.id, "أدرج شريك طلبات https://www.example-talabat.test/jo توصيل طعام");
  assert.match(listed!.result.prompt as string, /قناته الرسمية فقط/u);
  const directory = await turn(stranger, "شركاء جاسم");
  assert.match(directory, /partner-directory/u, directory.slice(0, 800));
  assert.match(directory, /www\.example-talabat\.test/u);
  assert.match(directory, /مُدرج/u);
  assert.match(directory, /السهم للتوصيل/u);
});

server.close();
await pool.end();
