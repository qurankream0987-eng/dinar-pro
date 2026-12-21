/**
 * Photos of a published listing by speech, inside the chat (owner request 2026-12-21): «أضف
 * الصورة», «احذف الصورة الثانية», «بدّل الصورة الأولى», «خلّ الصورة الثانية هي الرئيسية», also
 * after «الإعلان رقم N:» (what the in-chat edit card sends). Every change is a review card first;
 * nothing changes before «نعم»; the photos are the seller's own uploads, at most four.
 */
import "./listing-photo-shim";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { db, markets, offers, pool } from "@workspace/db";
import { eq } from "drizzle-orm";
import "./local-object-storage";
import app from "../src/app";
import { photoChange, photoEditRequest } from "../src/ai/seller-management";
import { uploadListingPhoto } from "./listing-photo-fixture";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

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
    headers: { ...(method !== "GET" ? { "content-type": "application/json", origin } : {}), ...(cookie ? { cookie } : {}), "X-Forwarded-For": `198.51.11.${(ip++ % 250) + 1}` },
    body: body === undefined ? (method === "GET" ? undefined : "{}") : JSON.stringify(body),
  });
  const text = await r.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {}
  return { status: r.status, data, text, cookie: r.headers.getSetCookie().find((v) => v.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
async function turn(cookie: string, conv: string, message: string, imageObjectPaths?: string[]) {
  const r = await fetch(`${origin}/api/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie, origin }, body: JSON.stringify({ message, clientMessageId: randomUUID(), ...(imageObjectPaths ? { imageObjectPaths } : {}) }) });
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
  return { payload: payloads.find((p: any) => p?.managementPreview) ?? payloads[0] ?? {}, body: String(done?.assistantMessage?.body ?? "") };
}
async function seller(name: string) {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const n = `79${String((Date.now() * 5 + 7919 * ip++) % 10_000_000).padStart(7, "0")}`;
  const created = await req("/auth/register", "POST", { displayName: name, phoneCountryCode: "+962", phoneNumber: n, accountCountry: "JO", password: "probe-password-1", confirmPassword: "probe-password-1", acceptTerms: true });
  assert.equal(created.status, 201, created.text);
  await req("/account/market", "PATCH", { marketId: "JO" }, created.cookie);
  return created.cookie;
}
const fields = (title: string, unitPrice = "20") => ({
  title,
  description: `${title} بحالة ممتازة ومناسبة للاستخدام اليومي`,
  category: "إلكترونيات",
  categoryId: "electronics",
  area: "خلدا",
  city: "عمان",
  attributes: { condition: "جديد", brand: "DINAR" },
  unitPrice,
  inventoryMode: "LIMITED",
  availableQuantity: 5,
  fulfilmentType: "PICKUP",
  pricingMode: "FIXED",
  imageUrl: "https://images.example.test/offer.png",
  imageUrls: [],
  contactSharing: { phone: true, whatsapp: false },
});
async function publish(cookie: string, title: string, unitPrice = "20") {
  const photo = await uploadListingPhoto(`${origin}/api`, cookie);
  const created = await req("/listings", "POST", { ...fields(title, unitPrice), imageUrl: photo, imageUrls: [], clientRequestId: randomUUID() }, cookie);
  assert.equal(created.status, 201, created.text);
  return created.data.id as string;
}
const row = async (id: string) => (await db.select().from(offers).where(eq(offers.id, id)))[0]!;
const photosOf = async (id: string) => {
  const data = (await row(id)).data as { imageUrl?: string; imageUrls?: string[] };
  return [data.imageUrl, ...(data.imageUrls ?? [])].filter(Boolean) as string[];
};
const upload = (cookie: string) => uploadListingPhoto(`${origin}/api`, cookie);

test("PH-01 the photo sentence is read; the next photo list follows the rules", () => {
  assert.deepEqual(photoEditRequest("أضف الصورة"), { kind: "ADD" });
  assert.deepEqual(photoEditRequest("ضيف هذه الصورة للإعلان"), { kind: "ADD" });
  assert.deepEqual(photoEditRequest("احذف الصورة الثانية"), { kind: "REMOVE", index: 2 });
  assert.deepEqual(photoEditRequest("شيل الصورة رقم 3"), { kind: "REMOVE", index: 3 });
  assert.deepEqual(photoEditRequest("احذف الصورة الأخيرة"), { kind: "REMOVE", index: -1 });
  assert.deepEqual(photoEditRequest("بدّل الصورة الأولى بهذه"), { kind: "REPLACE", index: 1 });
  assert.deepEqual(photoEditRequest("خلّ الصورة الثانية هي الرئيسية"), { kind: "MAIN", index: 2 });
  assert.equal(photoEditRequest("غير السعر الى 8"), undefined);
  assert.equal(photoEditRequest("احذف الإعلان الثاني"), undefined);

  const four = ["/a", "/b", "/c", "/d"];
  assert.match((photoChange(four, { kind: "ADD" }, ["/e"]) as { refusal: string }).refusal, /الحد 4/u);
  assert.match((photoChange(["/a"], { kind: "ADD" }, []) as { refusal: string }).refusal, /أرفق الصورة/u);
  assert.deepEqual((photoChange(["/a"], { kind: "ADD" }, ["/b"]) as { images: string[] }).images, ["/a", "/b"]);
  assert.match((photoChange(["/a"], { kind: "REMOVE", index: 1 }, []) as { refusal: string }).refusal, /بلا صورة/u);
  assert.deepEqual((photoChange(["/a", "/b", "/c"], { kind: "REMOVE", index: -1 }, []) as { images: string[] }).images, ["/a", "/b"]);
  assert.match((photoChange(["/a", "/b"], { kind: "REMOVE", index: 3 }, []) as { refusal: string }).refusal, /من 1 إلى 2/u);
  assert.deepEqual((photoChange(["/a", "/b"], { kind: "REPLACE", index: 2 }, ["/x"]) as { images: string[] }).images, ["/a", "/x"]);
  assert.match((photoChange(["/a", "/b"], { kind: "REPLACE", index: 2 }, []) as { refusal: string }).refusal, /صورة واحدة/u);
  assert.deepEqual((photoChange(["/a", "/b", "/c"], { kind: "MAIN", index: 3 }, []) as { images: string[] }).images, ["/c", "/a", "/b"]);
});

test("PH-02 conversation: add, make main, remove, replace — each reviewed, nothing changed before «نعم»", async () => {
  const cookie = await seller("بائع الصور");
  const id = await publish(cookie, "مروحة سقف خشبية");
  const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  const listed = await turn(cookie, conv, "اعرض لي إعلاناتي");
  assert.equal(listed.payload.surface, "MY_LISTINGS", listed.body);
  const first = await photosOf(id);
  assert.equal(first.length, 1);

  const added = await upload(cookie);
  const add = await turn(cookie, conv, "الإعلان رقم 1: أضف الصورة", [added]);
  assert.equal(add.payload.managementPreview?.listingId, id, add.body);
  assert.equal(add.payload.managementPreview.fieldLabel, "الصور");
  assert.deepEqual(await photosOf(id), first, "nothing changes before confirmation");
  assert.match((await turn(cookie, conv, "نعم")).body, /تم تنفيذ التغيير/u);
  const two = await photosOf(id);
  assert.equal(two.length, 2);
  assert.equal(two[0], first[0], "the new photo goes last");

  const main = await turn(cookie, conv, "خلّ الصورة الثانية هي الرئيسية");
  assert.equal(main.payload.managementPreview?.listingId, id, main.body);
  await turn(cookie, conv, "نعم");
  assert.deepEqual(await photosOf(id), [two[1], two[0]]);

  const remove = await turn(cookie, conv, "احذف الصورة الثانية");
  assert.equal(remove.payload.managementPreview?.listingId, id, remove.body);
  await turn(cookie, conv, "نعم");
  assert.deepEqual(await photosOf(id), [two[1]]);

  const last = await turn(cookie, conv, "احذف الصورة الأولى");
  assert.match(last.body, /بلا صورة/u, last.body);
  assert.equal(last.payload.managementPreview, undefined);

  const replacement = await upload(cookie);
  const replace = await turn(cookie, conv, "بدّل الصورة الأولى", [replacement]);
  assert.equal(replace.payload.managementPreview?.listingId, id, replace.body);
  await turn(cookie, conv, "نعم");
  const after1 = await photosOf(id);
  assert.equal(after1.length, 1);
  assert.notEqual(after1[0], two[1], "the photo was replaced");
});

test("PH-03 «الصورة الثانية» never picks the second listing; a position outside the list changes nothing; another seller's photo is refused", async () => {
  const cookie = await seller("بائع إعلانين");
  const a = await publish(cookie, "طاولة قهوة");
  const b = await publish(cookie, "كرسي مكتب");
  const conv = (await req("/ai/conversations", "POST", {}, cookie)).data.id;
  await turn(cookie, conv, "اعرض لي إعلاناتي");
  const ambiguous = await turn(cookie, conv, "احذف الصورة الثانية");
  assert.equal(ambiguous.payload.managementPreview, undefined, ambiguous.body);
  assert.equal((await photosOf(a)).length, 1);
  assert.equal((await photosOf(b)).length, 1);

  const outside = await turn(cookie, conv, "الإعلان رقم 9: غيّر السعر إلى 5");
  assert.match(outside.body, /هذا الرقم غير موجود/u, outside.body);

  const priced = await turn(cookie, conv, "الإعلان رقم 2: غيّر السعر إلى 15");
  assert.ok(priced.payload.managementPreview, priced.body);
  assert.ok([a, b].includes(priced.payload.managementPreview.listingId));
  await turn(cookie, conv, "إلغاء");

  const stranger = await seller("غريب الصور");
  const foreign = await upload(stranger);
  const r = await fetch(`${origin}/api/ai/conversations/${conv}/turns`, { method: "POST", headers: { "content-type": "application/json", cookie, origin }, body: JSON.stringify({ message: "الإعلان رقم 1: أضف الصورة", clientMessageId: randomUUID(), imageObjectPaths: [foreign] }) });
  assert.equal(r.status, 403, await r.text());
});
