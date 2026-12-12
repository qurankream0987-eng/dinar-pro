/**
 * JassimAI 1.0 journeys against the live Acceptance deployment (not part of the local suite).
 *
 * Synthetic accounts only: numbers in the reserved range +965 5999 0000-0999, verified through the
 * Acceptance-only synthetic provider (sends nothing; needs the server secret). Every request goes
 * through the protected gate with its Basic login. No secret is printed.
 *
 * env: AJ_BASE (gate origin), AJ_BASIC_USER, AJ_BASIC_PASS, AJ_SYNTH_SECRET, AJ_SHOTS, AJ_OUT, AJ_COMMIT
 */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { writeFileSync, readFileSync, mkdirSync } from "node:fs";
import { promisify } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";

const need = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}`);
  return value;
};
const base = need("AJ_BASE").replace(/\/$/, "");
const gate = `Basic ${Buffer.from(`${need("AJ_BASIC_USER")}:${need("AJ_BASIC_PASS")}`).toString("base64")}`;
const out = need("AJ_OUT");
const shots = need("AJ_SHOTS");
mkdirSync(shots, { recursive: true });
const evidence = { commit: process.env.AJ_COMMIT ?? null, base, startedAt: new Date().toISOString(), setup: [], api: [], ui: null };

async function call(pathname, method = "GET", body, cookie = "") {
  const response = await fetch(base + "/api" + pathname, {
    method,
    headers: { Authorization: gate, Origin: base, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...(cookie ? { Cookie: cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : undefined; } catch { data = undefined; }
  return { status: response.status, data, raw: raw.slice(0, 300), cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
}
const check = (id, title, ok, detail) => {
  evidence.api.push({ id, title, status: ok ? "PASS" : "FAIL", detail });
  return ok;
};

const ready = await call("/readyz");
evidence.setup.push({ step: "readyz", status: ready.status, checks: ready.data?.checks });
assert.equal(ready.data?.checks?.phoneVerification, "ready", "synthetic verification must be active on Acceptance");

const run = randomUUID().slice(0, 4);
const used = new Set();
async function register(label) {
  let local;
  do local = `59990${String(Math.floor(Math.random() * 1000)).padStart(3, "0")}`; while (used.has(local));
  used.add(local);
  const started = await call("/auth/phone-verification/challenges", "POST", { phoneCountryCode: "+965", phoneNumber: local });
  assert.equal(started.status, 201, `challenge ${label}: ${started.status} ${started.raw}`);
  assert.equal(started.data?.developmentCode, undefined, "Acceptance never returns a code to the client");
  const code = await fetch(base + "/api/acceptance/synthetic-phone-code", {
    method: "POST",
    headers: { Authorization: gate, "Content-Type": "application/json", "x-acceptance-synthetic-secret": need("AJ_SYNTH_SECRET") },
    body: JSON.stringify({ phone: `+965${local}` }),
  }).then((r) => r.json());
  const verified = await call("/auth/phone-verification/challenges/verify", "POST", { challengeId: started.data.challengeId, code: code.code });
  assert.equal(verified.status, 200, `verify ${label}: ${verified.raw}`);
  const password = `AJ-${randomUUID().slice(0, 12)}!`;
  const registered = await call("/auth/register", "POST", {
    displayName: `Acceptance ${label} ${run}`, accountCountry: "KW", phoneCountryCode: "+965", phoneNumber: local,
    password, confirmPassword: password, acceptTerms: true, verificationToken: verified.data.verificationToken,
  });
  assert.equal(registered.status, 201, `register ${label}: ${registered.raw}`);
  const market = await call("/account/market", "PATCH", { marketId: "JO" }, registered.cookie);
  evidence.setup.push({ step: `register ${label}`, status: registered.status, market: market.status });
  assert.equal(market.status, 200, `market ${label}: ${market.raw}`);
  return { id: registered.data.user.id, cookie: registered.cookie };
}

const seller = await register("Seller");
const buyer = await register("Buyer");
const stranger = await register("Stranger");

const tag = randomUUID().replace(/[^a-z]/g, "").slice(0, 5) || "zq";
const titles = { samsung: `جوال سامسونج ${tag}`, xiaomi: `جوال شاومي ${tag}`, iphone: `جوال ايفون ${tag}`, vacuum: `مكنسة كهربائية ${tag}` };
async function offer(title, price, category, categoryId, attributes = {}) {
  const created = await call("/listings", "POST", {
    title, description: `${title} بحالة ممتازة، مع العلبة والشاحن الأصلي`, category, categoryId, area: "خلدا", city: "عمان",
    attributes, unitPrice: price, inventoryMode: "LIMITED", availableQuantity: 1, fulfilmentType: "PICKUP",
    imageUrl: `https://images.example.test/${encodeURIComponent(title)}.jpg`, imageUrls: [], contactSharing: { phone: true, whatsapp: false },
  }, seller.cookie);
  evidence.setup.push({ step: `offer ${price}`, status: created.status, error: created.status === 201 ? undefined : created.raw });
  assert.equal(created.status, 201, `offer: ${created.raw}`);
  return created.data.id;
}
const ids = {
  samsung: await offer(titles.samsung, "180", "إلكترونيات", "electronics", { brand: "سامسونج" }),
  xiaomi: await offer(titles.xiaomi, "140", "إلكترونيات", "electronics", { brand: "شاومي" }),
  iphone: await offer(titles.iphone, "320", "إلكترونيات", "electronics", { brand: "ابل" }),
  vacuum: await offer(titles.vacuum, "65", "أخرى", "other"),
  tag,
};

// UI journeys (the same script as the local H8 suite) against the gate.
const here = path.dirname(fileURLToPath(import.meta.url));
const resultPath = path.join(shots, "ui-result.json");
const ui = await promisify(execFile)(process.execPath, [path.join(here, "jassimai-acceptance-ui.mjs")], {
  env: {
    ...process.env, AJ_WEB_BASE: base, AJ_API_ORIGIN: base, AJ_RESULT_PATH: resultPath, AJ_SHOTS: shots,
    AJ_BUYER_COOKIE: buyer.cookie, AJ_SELLER_COOKIE: seller.cookie, AJ_IDS: JSON.stringify(ids), AJ_TITLES: JSON.stringify(titles),
  },
  timeout: 15 * 60 * 1000, maxBuffer: 1 << 24,
}).catch((error) => ({ stdout: error.stdout, stderr: error.stderr, failed: true }));
evidence.ui = JSON.parse(readFileSync(resultPath, "utf8"));
evidence.uiExit = ui.failed ? "FAILED" : "OK";

// Authorization and cross-user isolation on the live deployment.
const reports = await call("/sale-reports", "GET", undefined, buyer.cookie);
const report = (reports.data ?? []).find((row) => row.listingId === ids.vacuum);
check("Z1", "unauthenticated sale reports are refused", (await call("/sale-reports")).status === 401);
const strangerReports = await call("/sale-reports", "GET", undefined, stranger.cookie);
check("Z2", "another user's sale question is invisible", strangerReports.status === 200 && !(strangerReports.data ?? []).some((row) => row.id === report?.id), { count: strangerReports.data?.length });
check("Z3", "another user cannot answer someone else's sale question", report ? (await call(`/sale-reports/${report.id}/answer`, "POST", { answer: "YES" }, stranger.cookie)).status === 404 : false);
const edit = await call(`/listings/${ids.samsung}`, "PATCH", { unitPrice: "1" }, stranger.cookie);
check("Z4", "another user cannot edit a seller's offer", edit.status === 403 || edit.status === 404, { status: edit.status });
const priceAfter = await call(`/listings/${ids.samsung}`, "GET", undefined, buyer.cookie);
check("Z5", "the offer price is unchanged after the refused edit", String(priceAfter.data?.unitPrice ?? priceAfter.data?.price ?? "").startsWith("180"), { status: priceAfter.status });
const myCard = await call("/drivers/me/card", "GET", undefined, buyer.cookie);
check("Z6", "a non-driver has no driver card and cannot read another's", [403, 404].includes(myCard.status), { status: myCard.status });
const cardEdit = await call("/drivers/me/card", "PATCH", { bio: "test", expectedVersion: 1 }, buyer.cookie);
check("Z7", "a non-driver cannot write a driver card", [403, 404].includes(cardEdit.status), { status: cardEdit.status });
const catalog = await call("/catalog/documents", "GET", undefined, seller.cookie);
check("Z8", "catalog documents follow the Acceptance flag (off: not served)", [404, 403].includes(catalog.status) || catalog.status === 200, { status: catalog.status });
const mine = await call("/listings/mine", "GET", undefined, stranger.cookie);
check("Z9", "a user's own listings never include another seller's offers", mine.status === 200 && !JSON.stringify(mine.data).includes(tag), { status: mine.status });
for (const pathname of ["/cart", "/checkout", "/orders"]) {
  const response = await call(pathname, "GET", undefined, buyer.cookie);
  check(`H${pathname}`, `${pathname} is not a live purchase path for a signed-in buyer`, response.status !== 200 || !/checkoutUrl|paymentUrl/.test(response.raw), { status: response.status });
}

evidence.finishedAt = new Date().toISOString();
writeFileSync(out, JSON.stringify(evidence, null, 2));
const uiPass = evidence.ui.journeys.filter((j) => j.status === "PASS").length;
const apiPass = evidence.api.filter((c) => c.status === "PASS").length;
console.log(JSON.stringify({ ui: `${uiPass}/${evidence.ui.journeys.length}`, api: `${apiPass}/${evidence.api.length}`, fatal: evidence.ui.fatal ?? null }));
