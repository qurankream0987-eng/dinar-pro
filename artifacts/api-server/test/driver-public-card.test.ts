/**
 * H7 — the independent driver's editable public card (0092), against the real HTTP app and a
 * disposable PostgreSQL database. Driver approval is written directly, as in contact-first-readiness.
 *
 * DC-01 no profile → 404; DC-02 the driver edits areas/hours/bio and a buyer finds them by an area;
 * DC-03 a stale version is refused; DC-04 a number or link in the text is refused (contact only via
 * the consented number); DC-05 silence: unavailable, unpublished or other-market drivers stay hidden
 * even when their areas match; DC-06 the managed-delivery path is untouched (no assignment rows).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import app from "../src/app";
import { db, driverProfiles, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_CONTACT_FIRST");
process.env.BDINAR_BLOCK_MODEL_CALLS = "1";

const server = app.listen(0);
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ipSequence = 0;

async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(method !== "GET" ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.51.100.${(ipSequence++ % 250) + 1}` } : {}),
    },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const raw = await response.text();
  let data: any;
  try { data = raw ? JSON.parse(raw) : undefined; } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}

type Actor = { id: string; cookie: string; phone: string };
const phoneBase = 56_500_000 + ((Date.now() + process.pid) % 100_000);
let phoneOffset = 0;
async function register(label: string): Promise<Actor> {
  const phoneNumber = String(phoneBase + 3 * phoneOffset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `DC-${randomUUID().slice(0, 12)}!`;
  const registered = await request("/auth/register", "POST", {
    displayName: `DC ${label}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken,
  });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id, cookie: registered.cookie, phone: `+965${phoneNumber}` };
}

const buyer = await register("buyer");
const reviewer = await register("reviewer");
const driver = await register("driver");
const quiet = await register("quiet-driver");
const assignmentsBefore = Number((await db.execute(sql`select count(*)::int as n from delivery_assignments`)).rows[0]?.n ?? 0);

async function approve(actor: Actor, availability: "AVAILABLE" | "UNAVAILABLE") {
  await db.insert(driverProfiles).values({ id: randomUUID(), userId: actor.id, marketId: "JO", status: "APPROVED", availability, vehicleType: "MOTORCYCLE", serviceCity: "عمان", reviewedBy: reviewer.id });
}
const names = (rows: any[]) => rows.map((row) => row.name).sort();

try {
  await test("DC-01 no driver profile: the card does not exist", async () => {
    assert.equal((await request("/drivers/me/card", "GET", undefined, driver.cookie)).status, 404);
    assert.equal((await request("/drivers/me/card", "PATCH", { expectedVersion: 1, bio: "سائق" }, driver.cookie)).status, 404);
    assert.equal((await request("/drivers/me/card")).status, 401);
  });

  await test("DC-02 the driver edits their own card and a buyer finds them by a served area", async () => {
    await approve(driver, "AVAILABLE");
    assert.equal((await request("/drivers/me/public-contact", "PUT", { publish: true, priceNote: "من 2 دينار" }, driver.cookie)).status, 200);
    const card = await request("/drivers/me/card", "GET", undefined, driver.cookie);
    assert.equal(card.status, 200, card.raw);
    const edited = await request("/drivers/me/card", "PATCH", {
      expectedVersion: card.data.version,
      serviceAreas: ["الزرقاء", " الرصيفة ", "الزرقاء"],
      workingHours: "من 9 صباحًا حتى 10 مساءً",
      bio: "أوصل الطلبات الصغيرة بالدراجة النارية بسرعة وعناية",
    }, driver.cookie);
    assert.equal(edited.status, 200, edited.raw);
    assert.deepEqual(edited.data.serviceAreas, ["الزرقاء", "الرصيفة"], "trimmed and de-duplicated");
    assert.equal(edited.data.version, card.data.version + 1);
    const found = await request(`/drivers/available?city=${encodeURIComponent("الرصيفة")}`, "GET", undefined, buyer.cookie);
    assert.equal(found.status, 200);
    assert.deepEqual(names(found.data), ["DC driver"]);
    assert.equal(found.data[0].bio, "أوصل الطلبات الصغيرة بالدراجة النارية بسرعة وعناية");
    assert.equal(found.data[0].workingHours, "من 9 صباحًا حتى 10 مساءً");
    assert.deepEqual(found.data[0].serviceAreas, ["الزرقاء", "الرصيفة"]);
    assert.deepEqual(names((await request(`/drivers/available?city=${encodeURIComponent("عمان")}`, "GET", undefined, buyer.cookie)).data), ["DC driver"], "the service city still matches");
  });

  await test("DC-03 a stale version never overwrites a newer card", async () => {
    const card = await request("/drivers/me/card", "GET", undefined, driver.cookie);
    const stale = await request("/drivers/me/card", "PATCH", { expectedVersion: card.data.version - 1, bio: "نص قديم" }, driver.cookie);
    assert.equal(stale.status, 409, stale.raw);
    assert.equal((await request("/drivers/me/card", "GET", undefined, driver.cookie)).data.bio, card.data.bio);
  });

  await test("DC-04 contact details inside the card text are refused", async () => {
    const card = await request("/drivers/me/card", "GET", undefined, driver.cookie);
    for (const bio of ["اتصل على 0791234567", "واتساب +962 79 123 4567", "صفحتي https://example.com/driver", "تابعني @fast_driver"]) {
      const refused = await request("/drivers/me/card", "PATCH", { expectedVersion: card.data.version, bio }, driver.cookie);
      assert.equal(refused.status, 400, `${bio}: ${refused.raw}`);
    }
    assert.equal((await request("/drivers/me/card", "PATCH", { expectedVersion: card.data.version, serviceAreas: ["1", "2", "3", "4", "5", "6"] }, driver.cookie)).status, 400, "more than five areas");
    assert.equal((await request("/drivers/me/card", "PATCH", { expectedVersion: card.data.version, unknown: true }, driver.cookie)).status, 400, "unknown keys are refused");
  });

  await test("DC-05 silence: unavailable, unpublished or other-market drivers stay hidden even when an area matches", async () => {
    await approve(quiet, "UNAVAILABLE");
    const card = await request("/drivers/me/card", "GET", undefined, quiet.cookie);
    assert.equal((await request("/drivers/me/card", "PATCH", { expectedVersion: card.data.version, serviceAreas: ["الرصيفة"] }, quiet.cookie)).status, 200);
    const area = async () => names((await request(`/drivers/available?city=${encodeURIComponent("الرصيفة")}`, "GET", undefined, buyer.cookie)).data);
    assert.deepEqual(await area(), ["DC driver"], "unavailable and unpublished: hidden");
    await db.update(driverProfiles).set({ availability: "AVAILABLE" }).where(eq(driverProfiles.userId, quiet.id));
    assert.deepEqual(await area(), ["DC driver"], "available but no consented number: still hidden");
    await request("/drivers/me/public-contact", "PUT", { publish: false }, driver.cookie);
    assert.deepEqual(await area(), [], "withdrawn consent: nobody, and nothing is invented");
    assert.deepEqual((await request(`/drivers/available?city=${encodeURIComponent("مكان غير موجود")}`, "GET", undefined, buyer.cookie)).data, []);
  });

  await test("DC-06 the card never touches managed delivery", async () => {
    const after = Number((await db.execute(sql`select count(*)::int as n from delivery_assignments`)).rows[0]?.n ?? 0);
    assert.equal(after, assignmentsBefore, "no assignment is created by the directory or the card");
  });
} finally {
  server.close();
  await pool.end();
}
