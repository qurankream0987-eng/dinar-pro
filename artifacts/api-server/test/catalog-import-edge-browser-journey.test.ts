/**
 * PDF catalog import in a real browser, outside the happy path (review, axis 8): a dropped upload,
 * a stale card, a double press, logout/login, a PDF with no products, cancelling with confirmation,
 * and editing a published imported product from «عروضي» with the existing edit page (390 and 1440, RTL).
 * Storage is an in-memory stand-in; no network.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, unlink, writeFile } from "node:fs/promises";
import { deflateSync } from "node:zlib";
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
  return { id: registered.data.user.id as string, cookie: registered.cookie, phoneNumber, password };
}

/** A one-page text PDF with no prices (no product can be read from it). */
function noProductsPdf() {
  const content = deflateSync(Buffer.from("BT /F1 14 Tf 50 700 Td (Meeting notes: call the supplier on Sunday) Tj ET"));
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    null,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const parts: Buffer[] = [Buffer.from("%PDF-1.7\n")];
  const offsets: number[] = [];
  let length = parts[0]!.length;
  objects.forEach((object, index) => {
    offsets.push(length);
    const chunk = object === null
      ? Buffer.concat([Buffer.from(`${index + 1} 0 obj\n<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`), content, Buffer.from("\nendstream\nendobj\n")])
      : Buffer.from(`${index + 1} 0 obj\n${object}\nendobj\n`);
    parts.push(chunk);
    length += chunk.length;
  });
  parts.push(Buffer.from(`xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${length}\n%%EOF\n`));
  return Buffer.concat(parts);
}

await test("PDF catalog edge cases in a real browser: drop, stale, double press, logout/login, no products, cancel, edit a published import", async () => {
  await db.update(markets).set({ isActive: true, status: "ACTIVE" }).where(eq(markets.id, "JO"));
  const merchant = await register("مطعم الحالات");
  const web = await startDinarBrowserTestWeb(base.replace(/\/api$/, ""));
  const resultPath = `/tmp/dinar-pdf-edge-${randomUUID()}.json`;
  const emptyPath = `/tmp/dinar-pdf-empty-${randomUUID()}.pdf`;
  await writeFile(emptyPath, noProductsPdf());
  try {
    await promisify(execFile)(process.execPath, [process.cwd() + "/../dinar/test/catalog-import-ui-edge.mjs"], {
      cwd: process.cwd() + "/../dinar",
      env: {
        ...process.env,
        PDF_WEB_BASE: web.baseUrl,
        PDF_COOKIE: merchant.cookie,
        PDF_PHONE: merchant.phoneNumber,
        PDF_PASSWORD: merchant.password,
        PDF_FILE: fileURLToPath(new URL("../test/fixtures/catalog-import/ar-menu.pdf", import.meta.url)),
        PDF_SECOND: fileURLToPath(new URL("../test/fixtures/catalog-import/images.pdf", import.meta.url)),
        PDF_EMPTY: emptyPath,
        PDF_RESULT: resultPath,
        ...(process.env.PDF_FAIL_SHOT ? { PDF_FAIL_SHOT: process.env.PDF_FAIL_SHOT } : {}),
      },
      timeout: 400_000,
      maxBuffer: 2 * 1024 * 1024,
    });
    const report = JSON.parse(await readFile(resultPath, "utf8"));
    console.log("PDF_EDGE", JSON.stringify(report));
    assert.equal(report.failure, undefined, report.failure);
    assert.deepEqual(report.pageErrors, []);
    assert.deepEqual(report.consoleErrors, []);
    const imports = await db.select().from(catalogImports).where(eq(catalogImports.ownerUserId, merchant.id));
    assert.deepEqual(imports.map((row) => row.status).sort(), ["DISCARDED", "REVIEW"], "the menu (open) and the cancelled one; nothing for the failed or empty uploads");
    const discarded = imports.find((row) => row.status === "DISCARDED")!;
    assert.equal([...stored.keys()].filter((key) => key.includes(discarded.id)).length, 0, "the cancelled file is deleted");
    const offersNow = await db.select().from(offers).where(eq(offers.sellerId, merchant.id));
    const published = offersNow.find((row) => row.id === report.listingId)!;
    assert.equal(published.status, "PUBLISHED", "published by the merchant's confirmed approval");
    assert.ok((published.data as any).catalogImport, "trace kept after the edit");
    assert.match(String((published.data as any).description), /صوص البيت/, "the edit page changed the real product");
    // Owner decision: approved products with a photo are published; those without one are kept as
    // the merchant's drafts (import trace kept). Nothing public lacks a real photo.
    for (const row of offersNow.filter((r) => (r.data as any).catalogImport)) {
      if (row.status === "PUBLISHED") assert.match(String((row.data as any).imageUrl), /^\/objects\/listing-photos\//, "published with a real photo");
      else assert.equal(row.status, "DRAFT", "anything not published is the merchant's draft");
    }
    // Exactly what the one approval published: the products still in review were never listed.
    const [menu] = imports.filter((row) => row.status === "REVIEW");
    // (published, or kept as a draft for lack of a photo); every listing row belongs to that approval.
    const approvedItems = (menu!.items as any[]).filter((i) => i.state === "PUBLISHED" || i.state === "SAVED").map((i) => i.listingId).sort();
    assert.deepEqual(offersNow.map((row) => row.id).sort(), approvedItems);
  } finally {
    await web.stop();
    await unlink(resultPath).catch(() => undefined);
    await unlink(emptyPath).catch(() => undefined);
  }
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
});
