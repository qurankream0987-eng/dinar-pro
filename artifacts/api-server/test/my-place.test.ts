/** My place (DINAR_MY_PLACE): consent, the filled sell card, the driver question, companies. No model, no provider, no money. */
import "./listing-photo-shim";
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { accountPlaces, db, driverProfiles, pool, privacyConsentEvents, users } from "@workspace/db";
import app from "../src/app";
import { areaCentre, areaChoices, areaNameAt, distanceKm, findPlaces, townsOf } from "../src/ai/places";
import { modelMessagesFor } from "../src/ai/model-turn";
import { listingDraft } from "../src/ai/listing-draft";
import { sellerContactSurface } from "../src/ai/contact-first-turns";
import { searchAvailableDrivers } from "../src/lib/driver-directory";
import { savedPlace, PLACE_NOTICE_VERSION } from "../src/lib/my-place";
import { planDelivery } from "../src/connect/delivery-fallback";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_CONTACT_FIRST");
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";
process.env.DINAR_MY_PLACE = "true";
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`;
after(async () => { server.close(); await pool.end(); });
const KHALDA = { lat: 31.9925, lng: 35.8405 };
const IRBID = { lat: 32.5512, lng: 35.8515 };

let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  const response = await fetch(base + path, { method, headers: { ...(method !== "GET" ? { "Content-Type": "application/json" } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.51.100.${(ip++ % 250) + 1}` } : {}) }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
  const raw = await response.text();
  let data: any; try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 56_500_000 + ((Date.now() + process.pid) % 100_000);
let offset = 0;
async function register(label: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `MP-${randomUUID().slice(0, 12)}!`;
  const made = await request("/auth/register", "POST", { displayName: `MP ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(made.status, 201, made.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, made.cookie)).status, 200);
  return { id: made.data.user.id as string, cookie: made.cookie };
}
type Actor = Awaited<ReturnType<typeof register>>;
const share = (actor: Actor, point: { lat: number; lng: number }, version = PLACE_NOTICE_VERSION) => request("/account/place", "PUT", { ...point, version }, actor.cookie);
const chats = new Map<string, string>();
async function say(actor: Actor, message: string) {
  if (!chats.get(actor.id)) chats.set(actor.id, (await request("/ai/conversations", "POST", {}, actor.cookie)).data.id);
  const response = await fetch(`${base}/ai/conversations/${chats.get(actor.id)}/turns`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: actor.cookie }, body: JSON.stringify({ message }) });
  const raw = await response.text();
  const done = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => JSON.parse(line.slice(5))).find((event) => event.type === "complete");
  assert.ok(done, `${message}: ${response.status} ${raw.slice(0, 300)}`);
  console.log(message, "→", done.assistantMessage.body);
  return JSON.stringify(done.assistantMessage);
}

const [seller, buyer, near, far, admin, other] = await Promise.all(["seller", "buyer", "near", "far", "admin", "other"].map(register)) as [Actor, Actor, Actor, Actor, Actor, Actor];
await db.update(users).set({ role: "ADMIN" }).where(eq(users.id, admin.id));

test("a point gets its own area name; named areas have a middle", () => {
  assert.equal(areaNameAt("JO", IRBID).city, "اربد");
  const khalda = areaNameAt("JO", KHALDA);
  console.log("name", khalda);
  assert.equal(khalda.city, "عمان");
  assert.ok(khalda.area);
  assert.deepEqual(areaNameAt("JO", { lat: 29.37, lng: 47.97 }), { area: "", city: "" });
  assert.deepEqual(areaNameAt("KW", IRBID), { area: "", city: "" });
  assert.ok(distanceKm(areaCentre("JO", "خلدا، عمان")!, KHALDA) < 4);
  assert.ok(distanceKm(areaCentre("JO", "إربد")!, IRBID) < 6);
  assert.equal(areaCentre("JO", "زقزوقستان"), undefined);
  assert.equal(areaCentre("JO", "الأردن"), undefined);
  assert.ok(townsOf("JO").includes("عمان") && townsOf("JO").includes("اربد"));
  const near = findPlaces("JO", { kinds: ["pharmacy"] }, IRBID);
  assert.ok(near.areaKnown && near.places.length && near.places.every((place) => distanceKm(place, IRBID) <= 8));
});

test("saved only with the notice agreed to, rounded, named, exported and forgotten on request", async () => {
  assert.equal((await request("/account/place", "PUT", { ...KHALDA, version: PLACE_NOTICE_VERSION })).status, 401);
  assert.equal((await share(other, KHALDA, "old")).status, 409);
  const saved = await share(other, KHALDA);
  assert.equal(saved.status, 200, saved.raw);
  assert.match(saved.data.place.label, /عمان/u);
  assert.doesNotMatch(saved.raw, /31\.99|35\.84/u);
  const [row] = await db.select().from(accountPlaces).where(eq(accountPlaces.userId, other.id));
  assert.deepEqual([row!.lat, row!.lng], [31.99, 35.84]);
  await share(other, IRBID);
  const events = () => db.select().from(privacyConsentEvents).where(and(eq(privacyConsentEvents.userId, other.id), eq(privacyConsentEvents.consentKey, "SAVED_PLACE")));
  assert.equal((await events()).length, 1);
  assert.match(await say(other, "احذف موقعي"), /حذفت موقعك/u);
  assert.equal(await savedPlace(other.id), undefined);
  assert.deepEqual((await events()).map((event) => event.granted).sort(), [false, true]);
  await share(other, KHALDA);
  await say(other, "أوقف مشاركة موقعي");
  assert.equal(await savedPlace(other.id), undefined);
  assert.equal((await share(other, KHALDA)).data.code, "LOCATION_SHARING_DISABLED");
});

test("off by default: nothing is saved, read or asked", async () => {
  process.env.DINAR_MY_PLACE = "false";
  try {
    assert.equal((await share(buyer, KHALDA)).status, 404);
    assert.equal((await request("/auth/me", "GET", undefined, buyer.cookie)).data.placeSharing, false);
    assert.doesNotMatch(modelMessagesFor("مرحبا", {}).map((entry) => entry.content).join(""), /userPlace/u);
  } finally { process.env.DINAR_MY_PLACE = "true"; }
});

test("the model is told only the area, or that none is saved", () => {
  const text = (userPlace: string | null) => modelMessagesFor("وين أقرب صيدلية", { userPlace }).map((entry) => entry.content).join("\n");
  assert.match(text("خلدا، عمان"), /"userPlace":"خلدا، عمان"/u);
  assert.match(text(null), /"userPlace":null/u);
  assert.match(text(null), /dinar-place/u);
});

test("the sell card is filled with the saved area and the account's phone, and stays editable", async () => {
  const conversation = randomUUID();
  const bare = await listingDraft(conversation, "أبي أبيع آيفون 13 مستعمل بـ300 دينار", "SELL", [], undefined, seller.id) as any;
  assert.equal(bare.draft.area, undefined);
  await share(seller, KHALDA);
  const filled = await listingDraft(conversation, "أبي أبيع آيفون 13 مستعمل بـ300 دينار", "SELL", [], undefined, seller.id) as any;
  assert.match(filled.draft.area, /عمان/u);
  assert.equal(filled.draft.sources.area, "DINAR_DERIVED");
  assert.equal(filled.draft.contactPreference, "ACCOUNT_PHONE");
  assert.ok(!filled.draftReview.missingFields.some((field: any) => field.field === "area"));
  const stated = await listingDraft(conversation, "أبي أبيع آيفون 13 مستعمل بـ300 دينار في الزرقاء", "SELL", [], undefined, seller.id) as any;
  assert.match(stated.draft.area, /الزرقاء/u);
});

test("sharing in the middle of a sale fills the area and goes on", async () => {
  const fresh = await register("mid-sale");
  await say(fresh, "أبي أبيع آيفون 13 مستعمل بـ300 دينار");
  await share(fresh, KHALDA);
  const reply = await say(fresh, "حفظت موقعي، أكمل");
  assert.match(reply, /"area":"[^"]*عمان/u);
  assert.doesNotMatch(reply, /"(?:area|title|description)":"حفظت/u);
});

test("individuals and companies register in the chat; an admin decides; the nearest come first", async () => {
  await share(near, KHALDA);
  await say(near, "أريد أشتغل سائق");
  const review = await say(near, "سيارة");
  assert.match(review, /رقم هاتف حسابك للمشترين/u);
  await say(near, "نعم");
  assert.match(await say(far, "سجّل شركة توصيل"), /ما اسم الشركة/u);
  const company = await say(far, "سجّل شركة توصيل باسم السهم السريع في الزرقاء");
  assert.match(company, /السهم السريع/u);
  await say(far, "نعم");
  const rows = await db.select().from(driverProfiles).where(eq(driverProfiles.marketId, "JO"));
  const of = (actor: Actor) => rows.find((row) => row.userId === actor.id)!;
  assert.deepEqual([of(near).status, of(near).serviceCity, of(near).companyName], ["PENDING_VERIFICATION", "عمان", null]);
  assert.deepEqual([of(far).status, of(far).serviceCity, of(far).companyName, of(far).vehicleType], ["PENDING_VERIFICATION", "الزرقاء", "السهم السريع", null]);
  assert.ok(of(near).publicPhone && of(far).publicPhone);
  const market = { id: "JO" } as any;
  const mine = async (at: { lat: number; lng: number }) => (await searchAvailableDrivers(market, { near: at })).map((driver) => driver.name).filter((name) => ["MP near", "السهم السريع"].includes(name));
  assert.deepEqual(await mine(KHALDA), []);
  assert.equal((await request("/admin/drivers", "GET", undefined, buyer.cookie)).status, 403);
  const waiting = await request("/admin/drivers", "GET", undefined, admin.cookie);
  assert.ok(waiting.data.some((row: any) => row.company === "السهم السريع"), waiting.raw);
  for (const actor of [near, far]) {
    assert.equal((await request(`/admin/drivers/${of(actor).id}/review`, "POST", { decision: "APPROVE" }, admin.cookie)).status, 200);
    await say(actor, "أنا متاح للتوصيل");
  }
  assert.deepEqual(await mine(KHALDA), ["MP near", "السهم السريع"]);
  assert.deepEqual(await mine({ lat: 32.07, lng: 36.09 }), ["السهم السريع", "MP near"]);
  assert.deepEqual(await mine(IRBID), []);
  assert.ok(!(await searchAvailableDrivers(market, { near: KHALDA, exclude: near.id })).some((driver) => driver.name === "MP near"));
});

test("«تريد سائقًا؟» is asked for a thing that is carried, not for a service", () => {
  const contact = (carried: boolean) => JSON.stringify(sellerContactSurface({ listingId: randomUUID(), title: "طاولة", sellerName: "س", unitPrice: "10", currency: "JOD", images: [], phones: [{ e164: "+962790000000", display: "0790000000" }], whatsapp: null, phoneVerified: false, canMessage: true, carried, saleReportId: "x" }, { id: "JO", currencyCode: "JOD" } as any));
  assert.match(contact(true), /نعم، أريد سائقًا لهذا العرض/u);
  assert.doesNotMatch(contact(false), /لهذا العرض/u);
});

test("an unverified phone blocks the approval unless the owner's temporary switch is on", async () => {
  const fresh = await register("unverified");
  await db.update(users).set({ phoneVerified: false }).where(eq(users.id, fresh.id));
  await share(fresh, IRBID);
  await say(fresh, "أريد أشتغل سائق");
  await say(fresh, "سيارة");
  await say(fresh, "نعم");
  const [profile] = await db.select().from(driverProfiles).where(eq(driverProfiles.userId, fresh.id));
  const approve = () => request(`/admin/drivers/${profile!.id}/review`, "POST", { decision: "APPROVE" }, admin.cookie);
  const listed = async () => (await request("/admin/drivers", "GET", undefined, admin.cookie)).data.find((row: any) => row.id === profile!.id);
  assert.equal((await listed()).canApprove, false);
  assert.equal((await approve()).status, 409);
  process.env.DINAR_DRIVER_UNVERIFIED_PHONE = "true";
  try {
    assert.equal((await listed()).canApprove, true);
    assert.doesNotMatch(await say(fresh, "حالة تسجيلي كسائق"), /توثيق رقم/u);
    const [{ phone }] = await db.select({ phone: users.normalizedPhone }).from(users).where(eq(users.id, fresh.id)) as [{ phone: string }];
    await db.update(users).set({ normalizedPhone: `none:${fresh.id}` }).where(eq(users.id, fresh.id));
    assert.equal((await approve()).status, 409, "no real number");
    await db.update(users).set({ normalizedPhone: phone }).where(eq(users.id, fresh.id));
    assert.equal((await approve()).status, 200);
  } finally { delete process.env.DINAR_DRIVER_UNVERIFIED_PHONE; }
});

test("after the seller's contact a yes finds the nearest driver and says where both are", async () => {
  const listed = await request("/listings", "POST", { title: "زقزوقة نحاسية", description: "زقزوقة نحاسية نظيفة كما أعلنها البائع", category: "أخرى", categoryId: "other", area: "خلدا، عمان", attributes: {}, unitPrice: "40", inventoryMode: "UNLIMITED", fulfilmentType: "PICKUP", imageUrl: await uploadListingPhoto(base, seller.cookie), imageUrls: [], contactSharing: { phone: true, whatsapp: false } }, seller.cookie);
  assert.equal(listed.status, 201, listed.raw);
  await say(buyer, "ابحث عن زقزوقة نحاسية");
  const contact = await say(buyer, "تواصل مع بائع الأول");
  assert.match(contact, /تريد سائقًا يوصله لك؟/u);
  const without = await say(buyer, "نعم");
  assert.match(without, /البائع في خلدا/u);
  assert.match(without, /driver-share-place/u);
  assert.ok(without.indexOf("MP near") > 0 && without.indexOf("MP near") < without.indexOf("السهم السريع"));
  await share(buyer, { lat: 32.07, lng: 36.09 });
  await say(buyer, "تواصل مع بائع الأول");
  const both = await say(buyer, "نعم، أريد سائقًا لهذا العرض");
  assert.match(both, /وأنت في [^"]*الزرقاء[^"]*كم بخط مستقيم/u);
  assert.doesNotMatch(both, /32\.07|36\.09|31\.99/u);
});

test("«وصّل لي» goes to the saved area; without one it still asks", async () => {
  const message = "وصل لي طاولة من الصويفية";
  assert.equal((await planDelivery({ marketId: "JO", message }))?.request.slots.DESTINATION, undefined);
  assert.equal((await planDelivery({ marketId: "JO", message, home: "خلدا عمان" }))?.request.slots.DESTINATION, "خلدا عمان");
});

test("a user whose device gives no point picks a known area instead", async () => {
  const offered = await request("/place-areas?country=JO");
  assert.deepEqual(offered.data.areas, areaChoices("JO"));
  assert.ok(offered.data.areas.length > 30 && offered.data.areas.includes("خلدا") && offered.data.areas.includes("اربد"));
  assert.equal(offered.data.optional, false);
  // A Kuwaiti account in the Jordan market: its user may live in Jordan, or not.
  assert.deepEqual((await request("/place-areas?country=KW", "GET", undefined, seller.cookie)).data, { areas: areaChoices("JO"), optional: true });
  const abroad = await register("abroad");
  assert.equal((await request("/account/market", "PATCH", { marketId: "KW" }, abroad.cookie)).status, 200);
  assert.deepEqual((await request("/place-areas?country=KW", "GET", undefined, abroad.cookie)).data, { areas: [], optional: true });
  const kept = await request("/account/place", "PUT", { name: "خلدا", version: PLACE_NOTICE_VERSION }, abroad.cookie);
  assert.equal(kept.data.place?.label, "خلدا، عمان", kept.raw);
  const actor = await register("picker");
  const put = (body: object) => request("/account/place", "PUT", { version: PLACE_NOTICE_VERSION, ...body }, actor.cookie);
  assert.equal((await put({ name: "زقزوقستان" })).data.code, "UNKNOWN_AREA");
  assert.equal(await savedPlace(actor.id), undefined);
  assert.equal((await put({ name: "خلدا" })).data.place.label, "خلدا، عمان");
  assert.ok(distanceKm((await savedPlace(actor.id))!, KHALDA) < 4);
  assert.equal((await put({ name: "اربد" })).data.place.label, "اربد");
  for (const name of areaChoices("JO")) assert.equal((await put({ name })).status, 200, name);
});

test("sign-up and sign-in say exactly what is wrong", async () => {
  const password = "right-password-1";
  const phoneNumber = String(phoneBase + 3 * offset++);
  const form = { displayName: "سامي", accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true };
  const field = async (change: object) => { const r = await request("/auth/register", "POST", { ...form, ...change }); assert.equal(r.status, 400, r.raw); return [r.data.field, r.data.error]; };
  assert.deepEqual(await field({ displayName: "س" }), ["displayName", "اكتب اسمك (من حرفين إلى 80 حرفًا)"]);
  assert.deepEqual(await field({ password: "short", confirmPassword: "short" }), ["password", "كلمة المرور يجب أن تكون من 12 إلى 128 حرفًا"]);
  assert.deepEqual(await field({ confirmPassword: "another-password" }), ["confirmPassword", "كلمتا المرور غير متطابقتين"]);
  assert.equal((await field({ acceptTerms: false }))[0], "acceptTerms");
  assert.equal((await field({ phoneNumber: "12" }))[0], "phoneNumber");
  const login = (change: object = {}) => request("/auth/login", "POST", { phoneCountryCode: "+965", phoneNumber, password, ...change });
  assert.deepEqual([(await login()).status, (await login()).data.code], [401, "PHONE_NOT_REGISTERED"]);
  const verify = async () => {
    const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
    return (await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode })).data.verificationToken;
  };
  assert.equal((await request("/auth/register", "POST", { ...form, verificationToken: await verify() })).status, 201);
  // Without a phone token, as on Acceptance: the answer comes from the number itself.
  const again = await request("/auth/register", "POST", form);
  assert.deepEqual([again.status, again.data.code, again.data.field], [409, "PHONE_ALREADY_REGISTERED", "phoneNumber"], again.raw);
  const wrong = await login({ password: "wrong-password-1" });
  assert.deepEqual([wrong.status, wrong.data.code, wrong.data.error], [401, "WRONG_PASSWORD", "كلمة المرور غير صحيحة"]);
  const before = process.env.BDINAR_REQUIRE_PHONE_VERIFICATION;
  process.env.BDINAR_REQUIRE_PHONE_VERIFICATION = "1";
  try {
    const known = await login({ password: "wrong-password-1" }), unknown = await login({ phoneNumber: String(phoneBase + 3 * offset++) });
    assert.deepEqual([known.status, known.raw], [unknown.status, unknown.raw], "with phone codes on, sign-in never tells whether a number is registered");
  } finally { if (before === undefined) delete process.env.BDINAR_REQUIRE_PHONE_VERIFICATION; else process.env.BDINAR_REQUIRE_PHONE_VERIFICATION = before; }
  assert.equal((await login()).status, 200);
});
