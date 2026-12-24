/**
 * The acceptance password gate inside the app: with ACCEPTANCE_GATE_PASSWORD set, the app's own
 * domain needs the same Basic credentials as the Caddy gate; health probes and the signed Whop
 * webhooks stay reachable; unset or in production nothing changes.
 */
import { test, after } from "node:test";
import assert from "node:assert/strict";
import { pool } from "@workspace/db";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";
requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
after(async () => {
  server.close();
  await pool.end();
});
const basic = (user: string, pass: string) => `Basic ${Buffer.from(`${user}:${pass}`).toString("base64")}`;
const get = (path: string, auth?: string) => fetch(origin + path, { headers: auth ? { authorization: auth } : {} });

test("AG-01 unset: nothing is gated", async () => {
  delete process.env.ACCEPTANCE_GATE_PASSWORD;
  assert.notEqual((await get("/api/markets")).status, 401);
});

test("AG-02 set: every page and API needs the credentials; probes and signed webhooks do not", async () => {
  process.env.ACCEPTANCE_GATE_PASSWORD = "gate-test-password";
  delete process.env.ACCEPTANCE_GATE_USER;
  try {
    const denied = await get("/api/markets");
    assert.equal(denied.status, 401);
    assert.match(denied.headers.get("www-authenticate") ?? "", /^Basic realm=/u);
    assert.equal((await get("/")).status, 401);
    assert.equal((await get("/api/markets", basic("acceptance", "wrong"))).status, 401);
    assert.equal((await get("/api/markets", basic("someone", "gate-test-password"))).status, 401);
    assert.notEqual((await get("/api/markets", basic("acceptance", "gate-test-password"))).status, 401);
    assert.notEqual((await get("/api/healthz")).status, 401);
    const webhook = await fetch(`${origin}/api/billing/whop/webhook`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.notEqual(webhook.status, 401, "the billing webhook is authenticated by its signature");
    const charset = await fetch(`${origin}/api/billing/whop/webhook`, { method: "POST", headers: { "content-type": "text/plain" }, body: "{}" });
    assert.notEqual(charset.status, 403, "the billing webhook passes the origin gate whatever its content type, like the orders webhook");
    const orders = await fetch(`${origin}/api/whop/webhooks`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.notEqual(orders.status, 401);
    process.env.DINAR_DEPLOYMENT_ENV = "production";
    assert.notEqual((await get("/api/markets")).status, 401, "never active in production");
  } finally {
    delete process.env.ACCEPTANCE_GATE_PASSWORD;
    delete process.env.DINAR_DEPLOYMENT_ENV;
  }
});

test("AG-03 passing once is remembered by a signed cookie, so a wrong account password does not bring the gate back", async () => {
  process.env.ACCEPTANCE_GATE_PASSWORD = "gate-test-password";
  const withCookie = async (cookie: string) => (await fetch(`${origin}/api/markets`, { headers: { cookie } })).status;
  try {
    assert.equal((await get("/api/markets", basic("acceptance", "wrong"))).headers.get("set-cookie"), null);
    const set = (await get("/api/markets", basic("acceptance", "gate-test-password"))).headers.getSetCookie().find((value) => value.startsWith("jassim_acceptance_gate="))!;
    assert.match(set, /HttpOnly; SameSite=Lax/u);
    assert.doesNotMatch(set, /gate-test-password/u);
    const held = set.split(";")[0]!;
    assert.notEqual(await withCookie(`other=1; ${held}`), 401);
    const [expires, signature] = held.split("=")[1]!.split(".") as [string, string];
    assert.equal(await withCookie(`jassim_acceptance_gate=${Number(expires) + 1000}.${signature}`), 401, "its expiry cannot be moved");
    assert.equal(await withCookie(`jassim_acceptance_gate=1000000000000.${signature}`), 401);
    process.env.ACCEPTANCE_GATE_PASSWORD = "changed-password";
    assert.equal(await withCookie(held), 401, "void when the password changes");
  } finally { delete process.env.ACCEPTANCE_GATE_PASSWORD; }
});
