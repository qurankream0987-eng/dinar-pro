/**
 * Phase 7 — every route the server really has, tried without permission.
 * The list comes from the running app, so a new admin route is covered the day it is added.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { db, pool, users } from "@workspace/db";
import { eq } from "drizzle-orm";
import app from "../src/app";
import { requireSafeReplitDevelopmentDatabase } from "./safe-development-database";

requireSafeReplitDevelopmentDatabase("BDINAR_TEST_DATABASE");
type Layer = { route?: { path: string | string[] | RegExp; methods: Record<string, boolean> }; handle?: { stack?: Layer[] } };
const routes = new Set<string>();
(function walk(stack: Layer[]) {
  for (const layer of stack) {
    if (layer.route) {
      for (const path of [layer.route.path].flat())
        if (typeof path === "string")
          for (const method of Object.keys(layer.route.methods)) if (method !== "_all") routes.add(`${method.toUpperCase()} ${path}`);
    } else if (layer.handle?.stack) walk(layer.handle.stack);
  }
})((app as unknown as { router: { stack: Layer[] } }).router.stack);
const all = [...routes].map((entry) => ({ method: entry.split(" ")[0]!, path: entry.slice(entry.indexOf(" ") + 1) }));
const admin = all.filter(({ path }) => path.startsWith("/admin"));

const server = app.listen(0, "127.0.0.1");
await new Promise<void>((resolve) => server.once("listening", resolve));
const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const fill = (path: string) => path.replace(/[:*]([A-Za-z]+)/gu, "unknown-1");
async function call(method: string, path: string, cookie = "", from = origin) {
  const response = await fetch(`${origin}/api${fill(path)}`, { method, redirect: "manual", headers: { origin: from, ...(cookie ? { cookie } : {}), ...(method === "GET" ? {} : { "content-type": "application/json" }) }, ...(method === "GET" ? {} : { body: "{}" }) });
  const text = await response.text();
  return { status: response.status, text, cookie: response.headers.getSetCookie().find((value) => value.startsWith("bdinar_session="))?.split(";")[0] ?? "" };
}
const phoneNumber = `79${(Date.now() % 10_000_000).toString().padStart(7, "0")}`;
const registered = await fetch(`${origin}/api/auth/register`, { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify({ displayName: "مستخدم عادي", phoneCountryCode: "+962", phoneNumber, accountCountry: "JO", password: "route-sweep-password-1", confirmPassword: "route-sweep-password-1", acceptTerms: true }) });
const user = (await registered.json() as { user: { id: string } }).user;
const cookie = registered.headers.getSetCookie().find((value) => value.startsWith("bdinar_session="))!.split(";")[0]!;

await test("RA-1 no admin route answers a visitor or an ordinary account", async () => {
  assert.ok(admin.length > 80, `only ${admin.length} admin routes found: the walk is broken`);
  const open: string[] = [];
  // 404 is not accepted: an unguarded route that merely did not find the id would give it too.
  for (const { method, path } of admin)
    for (const [who, session] of [["visitor", ""], ["user", cookie]] as const) {
      const { status } = await call(method, path, session);
      if (![401, 403].includes(status)) open.push(`${who} ${method} ${path} → ${status}`);
    }
  assert.deepEqual(open, []);
  assert.equal((await db.select({ role: users.role }).from(users).where(eq(users.id, user.id)))[0]!.role, "USER");
  console.log("ROUTES", JSON.stringify({ all: all.length, admin: admin.length }));
});

await test("RA-2 a page on another site cannot change anything with the user's session", async () => {
  const accepted: string[] = [];
  for (const { method, path } of all.filter((route) => route.method !== "GET" && !/webhook/u.test(route.path))) {
    const { status } = await call(method, path, cookie, "https://attacker.example");
    if (status < 400) accepted.push(`${method} ${path} → ${status}`);
  }
  assert.deepEqual(accepted, []);
});

await test("RA-3 no route fails with a server error on unknown ids, and none shows internals", async () => {
  const broken: string[] = [];
  for (const { method, path } of all) {
    if (/logout|stream|events$/u.test(path)) continue;
    const { status, text } = await call(method, path, cookie);
    if (status === 500 || /node_modules|\bat .+\.ts:\d+|select .+ from "/iu.test(text)) broken.push(`${method} ${path} → ${status} ${text.slice(0, 80)}`);
  }
  assert.deepEqual(broken, []);
});

server.closeAllConnections();
server.close();
await pool.end();
