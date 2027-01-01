/**
 * Smart needs (owner, 2027-01-01): what Jassim understands and offers without the model. Disposable local
 * PostgreSQL only; no provider, no network, no model.
 *
 *  SN-01 pure: a need said without naming a service is read by a table in code; a message that names its own
 *        product, asks to sell, or says more than a need is left alone.
 *  SN-02 chat: «شعري طويل» finds the barber with a warm line; with the flag off it is an ordinary search; a need
 *        with nothing published offers the next step in words and writes nothing.
 *  SN-03 warm wording: search and job replies written in code speak warmly with the same counts; off, the
 *        formal lines stay.
 *  SN-04 fitting offer: an empty rental home opened with a verified ride driver near offers one ride line; a
 *        search offers none, a lived-in home offers none, and the flag off offers none.
 *  SN-05 CV attach: a CV sent in the chat fills the person's own job profile with job facts only; the profile
 *        stays private; the CV's phone and email wait for one press of «اعرض رقمي وبريدي على بطاقتي», which shows
 *        the card with them to employers; a word removes them; off, the file is an ordinary document.
 *  SN-06 no job found: with no profile Jassim asks for the CV; with a field it names businesses in that field and
 *        sends them nothing; off, the old empty line stays.
 */
import "./listing-photo-shim";
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { candidateProfiles, db, driverProfiles, markets, partnerRegistryEntries, pool, serviceRequests } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
import { UPLOADED_PHOTO, resolveUploadedPhotos } from "./listing-photo-fixture";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
delete process.env.BDINAR_COMMERCE_MODE;
const { default: app } = await import("../src/app");
const { implicitNeedOf } = await import("../src/ai/implicit-needs");
app.locals.conversationModelGateway = {
  async proposeToolCall() {
    return { id: "c", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.9, conversationalReply: "إجابة عامة." }) };
  },
};
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  body = await resolveUploadedPhotos(body, (p, b) => request(p, "POST", b, cookie), cookie);
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.51.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 55_300_000 + ((Date.now() + process.pid) % 90_000);
let offset = 0;
async function register(name: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Needs-${randomUUID().slice(0, 10)}!`;
  const created = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(created.status, 201, created.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, created.cookie)).status, 200);
  return { id: created.data.user.id as string, cookie: created.cookie };
}
await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
const [seller, buyer] = await Promise.all(["حلاق الحي", "باحث عن حلاق"].map(register));
const conversation = async (who: { cookie: string }) => { const made = (await request("/ai/conversations", "POST", {}, who.cookie)).data; return (made.id ?? made.conversation?.id) as string; };
/** The assistant's text and the listing ids it showed. */
async function say(who: { cookie: string }, conv: string, message: string) {
  const response = await fetch(`${base}/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie: who.cookie }, body: JSON.stringify({ message, clientMessageId: randomUUID() }) });
  const raw = await response.text();
  const done = raw.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => { try { return JSON.parse(line.slice(5)); } catch { return {}; } }).find((event: any) => event.type === "complete");
  assert.ok(done, `${message}: ${raw.slice(0, 300)}`);
  const ids = (done.assistantMessage?.blocks ?? []).flatMap((block: any) => block.payload?.resourceIds ?? block.resourceIds ?? []);
  return { text: String(done.assistantMessage?.body ?? ""), ids: ids as string[] };
}

test("SN-01 pure: a need said without naming a service is read by a table in code", () => {
  assert.equal(implicitNeedOf("جاسم جعان شو في أكل")?.key, "HUNGRY");
  assert.equal(implicitNeedOf("انا جوعان")?.key, "HUNGRY");
  assert.equal(implicitNeedOf("شعري طويل")?.key, "HAIRCUT");
  assert.equal(implicitNeedOf("هاتفي انكسر")?.key, "PHONE_REPAIR");
  assert.equal(implicitNeedOf("جوالي خربان")?.key, "PHONE_REPAIR");
  assert.equal(implicitNeedOf("سيارتي خربت")?.key, "CAR_REPAIR");
  assert.equal(implicitNeedOf("المكيف ما بيبرد")?.key, "AC_REPAIR");
  assert.equal(implicitNeedOf("في تسريب بالحمام")?.key, "PLUMBER");
  assert.equal(implicitNeedOf("الكهربا قطعت")?.key, "ELECTRICIAN");
  assert.equal(implicitNeedOf("بدي انقل عفشي")?.key, "MOVING");
  assert.equal(implicitNeedOf("عطشان")?.key, "THIRSTY");
  assert.equal(implicitNeedOf("هاتفي انكسر")?.search, "صيانة هواتف");
  // A product named, a sale, an explicit search, or a long story: left as they are.
  assert.equal(implicitNeedOf("ابحث عن حلاق"), null);
  assert.equal(implicitNeedOf("ابيع هاتفي انكسر شاشته"), null);
  assert.equal(implicitNeedOf("احتاج صيانة هواتف"), null);
  assert.equal(implicitNeedOf("هاتفي انكسر امبارح وانا راجع من الشغل وبدي اعرف شو اعمل هلأ"), null);
  assert.equal(implicitNeedOf("كرسي مكتب"), null);
});

test("SN-02 chat: a need finds the service with a warm line; off, or nothing published, changes nothing", async () => {
  const TOKEN = randomUUID().slice(0, 4);
  const made = await request("/listings", "POST", { title: `حلاق رجالي ${TOKEN}`, description: "حلاقة شعر ودقن في خلدا", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice: "5.000", inventoryMode: "LIMITED", availableQuantity: 5, fulfilmentType: "SERVICE", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321" }, seller!.cookie);
  assert.equal(made.status, 201, made.raw);
  const listingId = made.data.id as string;
  process.env.DINAR_IMPLICIT_NEEDS = "true";
  try {
    const chat = await conversation(buyer!);
    const hair = await say(buyer!, chat, "شعري طويل");
    assert.match(hair.text, /حلاق/u);
    assert.match(hair.text, /ممكن يناسبوك/u, "the line says what Jassim understood, warmly");
    assert.ok(hair.ids.includes(listingId), `the barber is shown: ${JSON.stringify(hair)}`);
    const before = (await db.select({ id: serviceRequests.id }).from(serviceRequests).where(eq(serviceRequests.requesterId, buyer!.id))).length;
    const car = await say(buyer!, chat, "سيارتي خربت");
    assert.match(car.text, /ميكانيكي/u);
    assert.match(car.text, /بعد ما توافق/u, "the next step is only offered");
    assert.equal((await db.select({ id: serviceRequests.id }).from(serviceRequests).where(eq(serviceRequests.requesterId, buyer!.id))).length, before, "nothing is written");
    delete process.env.DINAR_IMPLICIT_NEEDS;
    const off = await say(buyer!, await conversation(buyer!), "شعري طويل");
    assert.doesNotMatch(off.text, /ممكن يناسبوك/u, "off: the old path answers");
  } finally {
    delete process.env.DINAR_IMPLICIT_NEEDS;
  }
});

test("SN-03 warm wording: code replies speak warmly with the same counts; off, the formal lines stay", async () => {
  const TOKEN = randomUUID().slice(0, 4);
  const made = await request("/listings", "POST", { title: `طاولة قهوة خشب ${TOKEN}`, description: "طاولة للاختبار فقط", category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice: "20.000", inventoryMode: "LIMITED", availableQuantity: 2, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321" }, seller!.cookie);
  assert.equal(made.status, 201, made.raw);
  process.env.DINAR_WARM_WORDING = "true";
  try {
    const chat = await conversation(buyer!);
    const found = await say(buyer!, chat, `ابحث عن طاولة قهوة ${TOKEN}`);
    assert.match(found.text, /^لقيتلك عرض واحد ممكن يعجبك ويناسب طلبك/u, found.text);
    const none = await say(buyer!, chat, `ابحث عن ثريا كريستال ${TOKEN}`);
    assert.match(none.text, /ما لقيت إشي مطابق في جاسم حاليًا/u, none.text);
    const jobs = await say(buyer!, await conversation(buyer!), `ابحث لي عن وظيفة غواص أعماق ${TOKEN}`);
    assert.match(jobs.text, /ما لقيت وظائف منشورة في جاسم تناسب طلبك/u, jobs.text);
    delete process.env.DINAR_WARM_WORDING;
    const formal = await say(buyer!, await conversation(buyer!), `ابحث عن طاولة قهوة ${TOKEN}`);
    assert.match(formal.text, /^وجدت عرضًا منشورًا واحدًا يطابق طلبك/u, formal.text);
  } finally {
    delete process.env.DINAR_WARM_WORDING;
  }
});

test("SN-04 fitting offer: a ride to see an empty rental home, only when it fits", async () => {
  const { rideToSeeFits } = await import("../src/lib/fitting-offers");
  assert.equal(rideToSeeFits({ title: "شقة للإيجار في خلدا", description: "فارغة وجاهزة للسكن" }), true);
  assert.equal(rideToSeeFits({ title: "شقة للإيجار في خلدا", description: "مفروشة ومسكونة حتى آخر الشهر" }), false);
  assert.equal(rideToSeeFits({ title: "شقة للبيع فارغة", description: "" }), false);
  assert.equal(rideToSeeFits({ title: "كرسي فارغ للإيجار", description: "" }), false);
  const TOKEN = [...randomUUID().slice(0, 6)].map((char) => "قمزدلفنسعرطبكهوج"[parseInt(char, 16)] ?? "ق").join("");
  const home = (title: string, description: string) => request("/listings", "POST", { title: `${title} ${TOKEN}`, description, category: "أخرى", categoryId: "other", area: "خلدا", city: "عمان", attributes: {}, unitPrice: "300.000", inventoryMode: "LIMITED", availableQuantity: 1, fulfilmentType: "PICKUP", imageUrl: UPLOADED_PHOTO, imageUrls: [], contactSharing: { phone: true, whatsapp: false }, contactPhone: "+962790000321" }, seller!.cookie);
  assert.equal((await home("شقة للإيجار فارغة", "جاهزة للمعاينة في أي وقت")).status, 201);
  const driver = await register("سائق نقل ركاب");
  const profileId = randomUUID();
  await db.insert(driverProfiles).values({ id: profileId, userId: driver.id, marketId: "JO", status: "APPROVED", availability: "AVAILABLE", serviceCity: "عمان", vehicleType: "CAR", serviceAreas: ["خلدا"] });
  await db.insert(partnerRegistryEntries).values({ id: randomUUID(), marketId: "JO", driverProfileId: profileId, createdBy: driver.id, rideStatus: "VERIFIED", rideLicenceRef: "TEST-LIC", rideInsuranceRef: "TEST-INS", rideReviewedBy: seller!.id, rideReviewedAt: new Date() });
  Object.assign(process.env, { DINAR_FITTING_OFFERS: "true", DINAR_JASSIM_RIDE: "true", DINAR_PARTNER_REGISTRY: "true" });
  try {
    const chat = await conversation(buyer!);
    const found = await say(buyer!, chat, `ابحث عن ${TOKEN}`);
    assert.ok(found.ids.length, found.text);
    assert.doesNotMatch(found.text, /سائق/u, "a search offers no ride");
    const opened = await say(buyer!, chat, "افتح الأول");
    assert.match(opened.text, /بقدر أشوفلك سائق معتمد قريب يوصلك/u, opened.text);
    assert.match(opened.text, /إلى خلدا/u);
    delete process.env.DINAR_FITTING_OFFERS;
    const chat2 = await conversation(buyer!);
    await say(buyer!, chat2, `ابحث عن ${TOKEN}`);
    assert.doesNotMatch((await say(buyer!, chat2, "افتح الأول")).text, /سائق/u, "off: no offer");
  } finally {
    for (const key of ["DINAR_FITTING_OFFERS", "DINAR_JASSIM_RIDE", "DINAR_PARTNER_REGISTRY"]) delete process.env[key];
  }
});

/** A one-page PDF of plain Helvetica lines, enough for the PDF reader. */
function pdfOf(lines: string[]): Buffer {
  const esc = (text: string) => text.replace(/[\\()]/g, (char) => `\\${char}`);
  const stream = `BT /F1 12 Tf 50 780 Td 16 TL ${lines.map((line) => `(${esc(line)}) Tj T*`).join(" ")} ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => { offsets.push(body.length); body += `${index + 1} 0 obj\n${object}\nendobj\n`; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(body, "latin1");
}

test("SN-05 CV attach: a CV fills the person's own private job profile with job facts only", async () => {
  const { readCv } = await import("../src/lib/cv-reading");
  const pure = readCv("Sara Ahmad\nAccountant\nPhone: +962 79 123 4567\nsara@example.com\nSummary\nCareful accountant with payroll and tax work for small shops.\nSkills\nExcel, SAP, Payroll\nExperience\n5 years of experience at Amman Trading");
  assert.equal(pure.changes.professionalTitle, "Accountant");
  assert.equal(pure.changes.experienceYears, 5);
  assert.ok(pure.changes.addSkills?.includes("SAP"), JSON.stringify(pure.changes));
  assert.equal(pure.phone, "+962791234567");
  assert.equal(pure.email, "sara@example.com");
  assert.doesNotMatch(JSON.stringify(pure.changes), /962|@/u, "no phone or email goes into the profile changes");
  const cv = pdfOf(["Omar Khaled", "Accountant", "Phone: +962 79 765 4321", "omar.k@example.com", "Summary", "Accountant with six years of payroll and tax work.", "Skills", "Excel, SAP, Payroll", "Experience", "6 years of experience at Jordan Foods"]);
  const person = await register("صاحب سيرة");
  let lastConversation = "";
  const send = async (file: string, note: string) => {
    const id = lastConversation = await conversation(person);
    const r = await fetch(`${base}/ai/conversations/${id}/documents`, { method: "POST", headers: { "content-type": "application/pdf", cookie: person.cookie, "X-File-Name": encodeURIComponent(file), "X-User-Text": encodeURIComponent(note) }, body: cv });
    const raw = await r.text(); let data: any; try { data = JSON.parse(raw); } catch {}
    return { status: r.status, data, raw };
  };
  process.env.DINAR_PDF_READ = "true";
  try {
    const off = await send("cv.pdf", "هاي سيرتي");
    assert.equal(off.status, 201, off.raw);
    assert.equal(off.data.mode, "DOCUMENT", "off: an ordinary document");
    process.env.DINAR_CV_ATTACH = "true";
    const on = await send("cv.pdf", "هاي سيرتي");
    assert.equal(on.status, 201, on.raw);
    assert.equal(on.data.mode, "CV");
    const reply = String(on.data.messages?.find?.((m: any) => m.actor === "ASSISTANT")?.body ?? JSON.stringify(on.data));
    assert.match(reply, /قرأت سيرتك/u, reply);
    assert.match(reply, /ملفك خاص/u, "private by default");
    assert.match(reply, /ما حطيتهم على بطاقتك/u);
    const reply2 = on.data.messages.find((m: any) => m.role === "ASSISTANT");
    const button = reply2?.blocks?.[0]?.payload?.control?.options?.[0];
    assert.equal(button?.message, "اعرض رقمي وبريدي على بطاقتي", JSON.stringify(reply2));
    const profileOf = async () => (await db.select().from(candidateProfiles).where(eq(candidateProfiles.userId, person.id)))[0]!;
    let profile = await profileOf();
    assert.equal(profile.professionalTitle, "Accountant");
    assert.equal(profile.experienceYears, 6);
    assert.equal(profile.visibility, "PRIVATE");
    assert.equal(profile.contactPhone, null, "the CV's phone waits for the press");
    assert.equal(profile.contactEmail, null, "the CV's email waits for the press");
    const pressed = await say(person, on.data.conversationId ?? lastConversation, button.message);
    assert.match(pressed.text, /بطاقتك صارت ظاهرة لأصحاب العمل/u, pressed.text);
    profile = await profileOf();
    assert.equal(profile.contactPhone, "+962797654321");
    assert.equal(profile.contactEmail, "omar.k@example.com");
    assert.equal(profile.visibility, "DISCOVERABLE");
    const { candidateCardView } = await import("../src/lib/employment");
    assert.equal(candidateCardView(profile).contactEmail, "omar.k@example.com", "employers see what was pressed");
    await say(person, lastConversation, "احذف بريدي");
    assert.equal((await profileOf()).contactEmail, null, "a word removes it");
  } finally {
    delete process.env.DINAR_PDF_READ;
    delete process.env.DINAR_CV_ATTACH;
  }
});

test("SN-06 no job found: ask for the CV, or name businesses in the field; nothing is sent", async () => {
  const { fieldOf } = await import("../src/lib/job-fallback");
  assert.equal(fieldOf(["محاسب"], "محاسب قانوني"), "محاسب محاسب قانوني");
  const TOKEN = [...randomUUID().slice(0, 6)].map((char) => "قمزدلفنسعرطبكهوج"[parseInt(char, 16)] ?? "ق").join("");
  const seeker = await register("باحث عن عمل");
  Object.assign(process.env, { DINAR_JOB_FALLBACK: "true", DINAR_PDF_READ: "true", DINAR_CV_ATTACH: "true" });
  try {
    const none = await say(seeker, await conversation(seeker), `ابحث لي عن وظيفة ${TOKEN}`);
    assert.match(none.text, /أرسل سيرتك الذاتية كملف PDF/u, none.text);
    delete process.env.DINAR_JOB_FALLBACK;
    const off = await say(seeker, await conversation(seeker), `ابحث لي عن وظيفة ${TOKEN}`);
    assert.doesNotMatch(off.text, /سيرتك/u, "off: the old empty line");
  } finally {
    for (const key of ["DINAR_JOB_FALLBACK", "DINAR_PDF_READ", "DINAR_CV_ATTACH"]) delete process.env[key];
  }
});

test.after(async () => {
  server.close();
  await pool.end();
});
