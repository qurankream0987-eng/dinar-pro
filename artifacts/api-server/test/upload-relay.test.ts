/** Uploads when the browser may not reach the bucket (no cross-origin rule): the server passes the file to the same signed URL. */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { startS3CompatibleTestServer } from "./s3-compatible-test-server";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_CONTACT_FIRST");
const bucket = await startS3CompatibleTestServer({ accessKeyId: "RELAYTESTKEY", secretAccessKey: "relay-test-secret-not-real-0000000", region: "auto", bucket: "relay-test" });
Object.assign(process.env, {
  OBJECT_STORAGE_PROVIDER: "s3", OBJECT_STORAGE_S3_ENDPOINT: bucket.endpoint, OBJECT_STORAGE_S3_REGION: "auto", OBJECT_STORAGE_S3_BUCKET: "relay-test",
  OBJECT_STORAGE_S3_ACCESS_KEY_ID: "RELAYTESTKEY", OBJECT_STORAGE_S3_SECRET_ACCESS_KEY: "relay-test-secret-not-real-0000000",
});
const { default: app } = await import("../src/app");
const { relayTarget } = await import("../src/lib/upload-relay");
const { pool } = await import("@workspace/db");
const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => { server.close(); await bucket.close(); await pool.end(); });

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
async function json(path: string, body: unknown, cookie = "") {
  const response = await fetch(`${origin}/api${path}`, { method: "POST", headers: { "Content-Type": "application/json", Cookie: cookie, ...(path.startsWith("/auth/") ? { "X-Forwarded-For": "198.51.100.77" } : {}) }, body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() as any, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const phoneNumber = String(56_500_000 + ((Date.now() + process.pid) % 90_000));
const started = await json("/auth/phone-verification/challenges", { phoneCountryCode: "+965", phoneNumber });
const verified = await json("/auth/phone-verification/challenges/verify", { challengeId: started.data.challengeId, code: started.data.developmentCode });
const password = `UR-${randomUUID().slice(0, 12)}!`;
const registered = await json("/auth/register", { displayName: "UR seller", accountCountry: "KW", phoneCountryCode: "+965", phoneNumber, password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken });
assert.equal(registered.status, 201, JSON.stringify(registered.data));
const { cookie } = registered;
const ticket = async () => (await json("/account/listing-photos/upload-url", { size: PNG.length, contentType: "image/png" }, cookie)).data as { uploadURL: string; objectPath: string };
const relay = (uploadURL: string, headers: Record<string, string> = {}, body: Buffer = PNG) => fetch(`${origin}/api/account/uploads`, { method: "PUT", headers: { "Content-Type": "image/png", Cookie: cookie, "X-Upload-Url": uploadURL, ...headers }, body: new Uint8Array(body) });

test("UR-1 the file reaches the signed URL and the photo's own check follows", async () => {
  const { uploadURL, objectPath } = await ticket();
  assert.equal((await relay(uploadURL)).status, 204);
  const done = await json("/account/listing-photos/complete", { objectPath }, cookie);
  assert.equal(done.status, 200, JSON.stringify(done.data));
  assert.equal(done.data.objectPath.replace("/sealed-", "/"), objectPath);
});

test("UR-2 no session, another host, a changed ticket or another kind of file sends nothing", async () => {
  const { uploadURL } = await ticket();
  const puts = () => bucket.requests.filter((item) => item.method === "PUT" && item.status === 200).length;
  const before = puts();
  assert.equal((await relay(uploadURL, { Cookie: "" })).status, 401);
  assert.equal((await relay(uploadURL, { Origin: "https://evil.example" })).status, 403);
  assert.equal((await relay(uploadURL, { "Content-Type": "text/html" })).status, 403);
  for (const other of ["http://169.254.169.254/latest?X-Amz-Signature=x", uploadURL.replace("127.0.0.1", "localhost"), uploadURL.split("?")[0]!, uploadURL.replace("/private/", "/public/"), uploadURL.replace("/private/", "/private/%2e%2e/public/")])
    assert.equal((await relay(other)).status, 400, other.split("?")[0]);
  assert.equal((await relay(uploadURL.replace(/listing-photos\/[^/]+/u, "listing-photos/someone-else"))).status, 502, "the bucket refuses a changed path");
  assert.equal(puts(), before);
});

test("UR-3 the bucket's address follows its style", () => {
  const env = { ...process.env, OBJECT_STORAGE_S3_ENDPOINT: "https://objects.example.test", OBJECT_STORAGE_S3_URL_STYLE: "virtual" };
  assert.ok(relayTarget("https://relay-test.objects.example.test/private/a.png?X-Amz-Signature=x", env));
  assert.equal(relayTarget("https://other.objects.example.test/private/a.png?X-Amz-Signature=x", env), undefined);
  assert.equal(relayTarget("https://relay-test.objects.example.test/private/a.png?X-Amz-Signature=x", { ...env, OBJECT_STORAGE_PROVIDER: "" }), undefined);
});

test("UR-4 in a browser the direct way is blocked and the app's upload still works", async () => {
  const { chromium } = await import(pathToFileURL(resolve("../dinar/node_modules/@playwright/test/index.mjs")).href);
  // Loaded at run time: esbuild cannot be bundled into the suite.
  const { transformSync } = createRequire(resolve("package.json"))("esbuild") as typeof import("esbuild");
  const source = transformSync(await readFile(resolve("../dinar/src/lib/upload-file.ts"), "utf8"), { loader: "ts", format: "esm" }).code.replace(/export\s*\{[^}]*\};?/u, "").replaceAll("export ", "");
  const browser = await chromium.launch();
  try {
    const context = await browser.newContext();
    const [name, value] = cookie.split("=") as [string, string];
    await context.addCookies([{ name, value, url: origin }]);
    // The app's own function, defined before the page (its script rule stays in force).
    await context.addInitScript(`${source}\nglobalThis.putFile = putFile;`);
    const page = await context.newPage();
    await page.goto(`${origin}/api/healthz`);
    const { uploadURL, objectPath } = await ticket();
    const result = await page.evaluate(async ({ uploadURL, bytes }: { uploadURL: string; bytes: number[] }) => {
      const file = new File([new Uint8Array(bytes)], "a.png", { type: "image/png" });
      const direct = await fetch(uploadURL, { method: "PUT", headers: { "Content-Type": file.type }, body: file, credentials: "omit" }).then((r) => String(r.status), () => "blocked");
      const { putFile } = globalThis as unknown as { putFile(url: string, file: File): Promise<Response> };
      return { direct, status: (await putFile(uploadURL, file)).status };
    }, { uploadURL, bytes: [...PNG] });
    assert.deepEqual(result, { direct: "blocked", status: 204 });
    assert.equal((await json("/account/listing-photos/complete", { objectPath }, cookie)).status, 200);
  } finally {
    await browser.close();
  }
});
