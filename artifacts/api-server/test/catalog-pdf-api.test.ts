/**
 * The catalog route, end to end: a seller uploads a price list, reviews the extracted draft at its
 * revision, and reads the approved Smart Catalog Contract. Another seller can never read it.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { db, markets, pool } from "@workspace/db";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = 0;

async function request(path: string, method = "GET", body?: unknown, cookie = "", headers: Record<string, string> = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined && !(body instanceof Uint8Array) ? { "content-type": "application/json" } : {}),
      ...(body instanceof Uint8Array ? { "content-type": "application/pdf" } : {}),
      ...(cookie ? { cookie } : {}),
      ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.63.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : body instanceof Uint8Array ? Buffer.from(body) : JSON.stringify(body),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}

const phoneBase = 55_600_000 + ((Date.now() + process.pid) % 90_000);
let offset = 0;
async function register(name: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Cat-${randomUUID().slice(0, 10)}!`;
  const registered = await request("/auth/register", "POST", {
    displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password,
    acceptTerms: true, verificationToken: verified.data.verificationToken,
  });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id as string, cookie: registered.cookie };
}

const pdf = async (name: string) => new Uint8Array(await readFile(new URL(`../test/fixtures/catalog/${name}`, import.meta.url)));

test("a seller uploads a price list, reviews it, and gets an approved contract", async () => {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const [seller, stranger] = await Promise.all([register("بائع الكتالوج"), register("غريب")]);

  const uploaded = await request("/catalog/documents", "POST", await pdf("ar-price-list.pdf"), seller.cookie, { "x-file-name": encodeURIComponent("قائمة-الأسعار.pdf") });
  assert.equal(uploaded.status, 201, uploaded.raw);
  assert.equal(uploaded.data.document.sourceKind, "PDF_TEXT");
  assert.equal(uploaded.data.document.fileName, "قائمة-الأسعار.pdf");
  assert.equal(uploaded.data.draft.status, "IN_REVIEW");
  assert.equal(uploaded.data.draft.summary.approved, 0, "nothing is approved on upload");
  const items: any[] = uploaded.data.draft.items;
  assert.equal(items.length, 4);
  const burger = items.find((item) => item.title.includes("برغر"));
  assert.ok(burger);
  assert.equal(burger.priceMinor, 2500);
  assert.equal(burger.provenance.price.source, "PDF_TEXT");
  assert.equal(burger.provenance.price.page, 1);
  const salad = items.find((item) => item.title.includes("سلطة"));
  assert.equal(salad.priceMinor, null);
  assert.ok(salad.issues.includes("NO_PRICE_FOUND"));

  // Another seller sees nothing.
  assert.equal((await request(`/catalog/drafts/${uploaded.data.draft.id}`, "GET", undefined, stranger.cookie)).status, 404);

  // The seller approves the burger at the revision they were shown.
  const approved = await request(`/catalog/drafts/${uploaded.data.draft.id}/review`, "POST", { action: "APPROVE_ITEM", revision: 1, itemId: burger.id }, seller.cookie);
  assert.equal(approved.status, 200, approved.raw);
  assert.equal(approved.data.revision, 2);
  assert.ok(approved.data.changed.includes(burger.id));

  // The same decision sent again from a stale tab is refused, not applied twice.
  const stale = await request(`/catalog/drafts/${uploaded.data.draft.id}/review`, "POST", { action: "REJECT_ITEM", revision: 1, itemId: burger.id }, seller.cookie);
  assert.equal(stale.status, 409);
  assert.equal(stale.data.code, "STALE_REVISION");

  // The contract holds exactly the approved item, priced and with the engine's option shape.
  const contract = await request(`/catalog/drafts/${uploaded.data.draft.id}/contract`, "GET", undefined, seller.cookie);
  assert.equal(contract.status, 200, contract.raw);
  assert.equal(contract.data.contract, "dinar.smart-catalog");
  assert.equal(contract.data.version, 1);
  assert.equal(contract.data.currency, "JOD");
  assert.equal(contract.data.items.length, 1);
  const item = contract.data.items[0];
  assert.equal(item.priceMinor, 2500);
  assert.equal(item.options.length, 2);
  assert.deepEqual(item.options[0].values.map((value: any) => [value.label, value.deltaMinor]), [["صغير", 0], ["كبير", 1250]]);
  assert.equal(item.source.documentId, uploaded.data.document.id);
});

test("a document with no price is refused by the contract until the seller supplies one", async () => {
  const seller = await register("بائع بلا سعر");
  const uploaded = await request("/catalog/documents", "POST", await pdf("ar-price-list.pdf"), seller.cookie);
  assert.equal(uploaded.status, 201, uploaded.raw);
  const salad = (uploaded.data.draft.items as any[]).find((item) => item.title.includes("سلطة"));
  const refused = await request(`/catalog/drafts/${uploaded.data.draft.id}/review`, "POST", { action: "APPROVE_ITEM", revision: 1, itemId: salad.id }, seller.cookie);
  assert.equal(refused.status, 422);
  assert.equal(refused.data.code, "PRICE_REQUIRED");
  const edited = await request(`/catalog/drafts/${uploaded.data.draft.id}/review`, "POST", { action: "EDIT_ITEM", revision: 1, itemId: salad.id, patch: { priceMinor: 1800 } }, seller.cookie);
  assert.equal(edited.status, 200, edited.raw);
  const after2 = await request(`/catalog/drafts/${uploaded.data.draft.id}/review`, "POST", { action: "APPROVE_ITEM", revision: 2, itemId: salad.id }, seller.cookie);
  assert.equal(after2.status, 200, after2.raw);
  assert.deepEqual(after2.data.items.find((item: any) => item.id === salad.id).edited, ["priceMinor"]);
  const contract = await request(`/catalog/drafts/${uploaded.data.draft.id}/contract`, "GET", undefined, seller.cookie);
  assert.equal(contract.data.items[0].source.edited, true, "the contract says the price came from the seller");
  assert.equal(contract.data.items[0].priceMinor, 1800);
});

test("a scan nobody can read produces an empty draft with a reason, not invented products", async () => {
  const seller = await register("بائع ممسوح");
  const uploaded = await request("/catalog/documents", "POST", await pdf("ar-scanned.pdf"), seller.cookie);
  assert.equal(uploaded.status, 201, uploaded.raw);
  assert.equal(uploaded.data.document.sourceKind, "OCR");
  assert.equal(uploaded.data.draft.items.length, 0);
  assert.ok(uploaded.data.draft.warnings.some((warning: string) => warning.includes("OCR")), JSON.stringify(uploaded.data.draft.warnings));
});

test("something that is not a PDF is refused before any parsing", async () => {
  const seller = await register("بائع ملف خاطئ");
  const notPdf = new TextEncoder().encode("this is not a pdf at all");
  const response = await request("/catalog/documents", "POST", notPdf, seller.cookie);
  assert.equal(response.status, 415);
  assert.match(response.raw, /PDF/);
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});
