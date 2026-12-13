/**
 * PDF-to-Product-Catalog in a real browser (Chromium, 390 and 1440, RTL): the merchant attaches a
 * real Arabic two-page PDF in the JassimAI composer, reviews every product as the marketplace
 * product card, sets the publication data, fixes a price, removes a duplicate and confirms the
 * publication. The database then holds exactly the approved products as PUBLISHED listings, and
 * nothing the merchant did not approve. Storage is an in-memory stand-in; no network.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, unlink } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { db, markets, offers, catalogImports, pool } from "@workspace/db";
import { ObjectStorageService, ObjectNotFoundError } from "../src/lib/objectStorage";
import { startDinarBrowserTestWeb } from "./browser-test-web-server";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
// G-13: PDF catalog import is OFF by default in 1.0; these suites exercise it switched on.
process.env.DINAR_CATALOG_IMPORT = "true";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
const stored = new Map<string, { bytes: Buffer; contentType: string; owner?: string; visibility?: string }>();
const storage = ObjectStorageService.prototype as any;
storage.saveObjectEntityFromBuffer = async (path: string, bytes: Buffer, contentType: string) => {
  if (stored.has(path)) return false;
  stored.set(path, { bytes: Buffer.from(bytes), contentType });
  return true;
};
storage.getObjectEntityFile = async (path: string) => {
  const entry = stored.get(path);
  if (!entry) throw new ObjectNotFoundError();
  return { name: path, getMetadata: async () => [{ size: String(entry.bytes.length), contentType: entry.contentType, generation: "1" }], download: async () => [Buffer.from(entry.bytes)], delete: async () => void stored.delete(path) };
};
// Published product photos are served like any listing photo (the route streams through downloadObject).
storage.downloadObject = async (file: { name: string }) => {
  const entry = stored.get(file.name);
  if (!entry) throw new ObjectNotFoundError();
  return new Response(Buffer.from(entry.bytes), { headers: { "Content-Type": entry.contentType, "Cache-Control": "private, max-age=0" } });
};
storage.trySetObjectEntityAclPolicy = async (path: string, policy: { owner: string; visibility: string }) => {
  const entry = stored.get(path);
  if (!entry) throw new ObjectNotFoundError();
  Object.assign(entry, policy);
  return path;
};
storage.canAccessObjectEntity = async ({ userId, objectFile }: { userId?: string; objectFile: { name: string } }) => {
  const entry = stored.get(objectFile.name);
  return Boolean(entry && (entry.visibility === "public" || entry.owner === userId));
};
const { default: app } = await import("../src/app");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${(server.address() as any).port}/api`;
let ip = 0;
async function request(path: string, method = "GET", body?: unknown, cookie = "") {
  const response = await fetch(base + path, {
    method,
    headers: { ...(method !== "GET" ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}), ...(path.startsWith("/auth/") ? { "X-Forwarded-For": `198.72.${Math.floor(ip / 250)}.${(ip++ % 250) + 1}` } : {}) },
    body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
  });
  const raw = await response.text();
  let data: any;
  try { data = JSON.parse(raw); } catch { data = undefined; }
  return { status: response.status, data, raw, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneBase = 51_650_000 + ((Date.now() + process.pid) % 150_000);
let offset = 0;
async function register(name: string) {
  const phoneNumber = String(phoneBase + 3 * offset++);
  const started = await request("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber });
  const verified = await request("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: started.data.developmentCode });
  const password = `Pdf-${randomUUID().slice(0, 10)}!`;
  const registered = await request("/auth/register", "POST", { displayName: name, phoneCountryCode: "+965", phoneNumber, accountCountry: "KW", password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
  assert.equal(registered.status, 201, registered.raw);
  assert.equal((await request("/account/market", "PATCH", { marketId: "JO" }, registered.cookie)).status, 200);
  return { id: registered.data.user.id as string, cookie: registered.cookie };
}

await test("PDF catalog in a real browser at 390 and 1440: composer upload, review card, edit, remove, save selected", async () => {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const merchant = await register("مطعم الملف");
  const web = await startDinarBrowserTestWeb(base.replace(/\/api$/, ""));
  const resultPath = `/tmp/dinar-pdf-browser-${randomUUID()}.json`;
  try {
    await promisify(execFile)(process.execPath, [process.cwd() + "/../dinar/test/catalog-import-ui.mjs"], {
      cwd: process.cwd() + "/../dinar",
      env: {
        ...process.env,
        PDF_WEB_BASE: web.baseUrl,
        PDF_COOKIE: merchant.cookie,
        PDF_FILE: fileURLToPath(new URL("../test/fixtures/catalog-import/ar-menu.pdf", import.meta.url)),
        PDF_RESULT: resultPath,
        ...((process.env.PDF_SHOT ?? process.env.DINAR_PDF_SHOT) ? { PDF_SHOT: process.env.PDF_SHOT ?? process.env.DINAR_PDF_SHOT } : {}),
      },
      timeout: 300_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    const report = JSON.parse(await readFile(resultPath, "utf8"));
    console.log("PDF_BROWSER", JSON.stringify(report));
    assert.equal(report.failure, undefined, report.failure);
    assert.deepEqual(report.widths, [390, 1440]);
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.consoleErrors, []);
    assert.deepEqual(report.unexpectedExternalRequests, []);
    const [imported] = await db.select().from(catalogImports).where(eq(catalogImports.ownerUserId, merchant.id));
    assert.ok(imported, "one import recorded");
    const drafts = await db.select().from(offers).where(eq(offers.sellerId, merchant.id));
    assert.ok(drafts.length >= 2);
    // Owner decision: approved products with a photo are published; those without one are kept as
    // the merchant's drafts (import trace kept). Nothing public lacks a real photo.
    for (const row of drafts.filter((r) => (r.data as any).catalogImport)) {
      if (row.status === "PUBLISHED") assert.match(String((row.data as any).imageUrl), /^\/objects\/listing-photos\//, "published with a real photo");
      else assert.equal(row.status, "DRAFT", "anything not published is the merchant's draft");
    }
    // What the merchant never approved, or the document left ambiguous, is not listed.
    const titles = drafts.map((row) => row.data.title);
    assert.ok(!titles.some((title) => String(title).startsWith("كيك")), "a line with two prices is never published");
    assert.ok(!titles.includes("قهوة عربية"), "a price with an unclear currency is never published");
    assert.match(report.liveHref, new RegExp(`^/listings/(${drafts.map((row) => row.id).join("|")})$`), "the live card links to the real listing");
    assert.match(report.previewHref, /^\/listings\/catalog-preview-/, "a preview never links to a listing");
    const byTitle = Object.fromEntries(drafts.map((row) => [row.data.title, row]));
    assert.equal(byTitle["برغر نباتي"]?.unitPriceMinor, 2750, "the merchant's edited price, not a guess");
    assert.equal(byTitle["برغر كلاسيك"]?.unitPriceMinor, 2500);
    assert.equal(drafts.filter((row) => row.data.title === "برغر كلاسيك").length, 1, "the removed duplicate was not published");
    assert.ok(drafts.every((row) => row.data.catalogImport?.importId === imported!.id));
  } finally {
    await web.stop();
    await unlink(resultPath).catch(() => undefined);
  }
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});
