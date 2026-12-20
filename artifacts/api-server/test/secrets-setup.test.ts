import assert from "node:assert/strict";
import { test } from "node:test";
import type { AddressInfo } from "node:net";
import express from "express";
import { INTEGRATIONS, WRITABLE_FIELDS, checkFieldValue } from "../src/lib/secrets-setup/catalog";
import { ACCEPTANCE_TARGET, checkRuntimeTarget, installVariables } from "../src/lib/secrets-setup/railway";

const SECRET = "gsk_LEAKCANARY_0123456789abcdef";
const TOKEN = "railway-token-LEAKCANARY-xyz";
const okEnv = {
  DINAR_SECRETS_SETUP_ENABLED: "true",
  DINAR_SECRETS_SETUP_RAILWAY_TOKEN: TOKEN,
  DINAR_SECRETS_SETUP_OWNER_IDS: "owner-1",
  RAILWAY_PROJECT_ID: ACCEPTANCE_TARGET.projectId,
  RAILWAY_ENVIRONMENT_ID: ACCEPTANCE_TARGET.environmentId,
  RAILWAY_SERVICE_ID: ACCEPTANCE_TARGET.serviceId,
};

test("catalog: only configurable integrations are writable; deferred ones expose no fields", () => {
  for (const i of INTEGRATIONS) if (i.status !== "CONFIGURABLE") assert.equal(i.fields.length, 0, i.id);
  const whopCredentials = new Set(["WHOP_API_KEY", "WHOP_WEBHOOK_SECRET", "WHOP_COMPANY_ID"]);
  for (const name of WRITABLE_FIELDS.keys()) {
    if (whopCredentials.has(name)) continue;
    assert.doesNotMatch(name, /^(WHOP_|DINAR_WHOP_|BDINAR_|RAILWAY_|DATABASE_URL$|SESSION_SECRET$|DINAR_SECRETS_SETUP_|DINAR_AI_PROVIDER$|DINAR_AI_MODEL$|DINAR_PHONE_VERIFICATION_PROVIDER$|DINAR_CONNECT_)/);
    const f = WRITABLE_FIELDS.get(name)!.field;
    if (name.startsWith("VITE_")) assert.notEqual(f.kind, "secret", name);
  }
});

test("catalog: model gateways and Whop credentials are writable; payment switches never are", () => {
  for (const name of ["OPENROUTER_API_KEY", "GROQ_API_KEY", "DINAR_TAVILY_API_KEY", "DINAR_VERCEL_AI_GATEWAY_API_KEY", "DINAR_CLOUDFLARE_AI_ACCOUNT_ID", "DINAR_CLOUDFLARE_AI_API_TOKEN", "DINAR_GEMINI_API_KEY", "DINAR_NVIDIA_API_KEY", "DINAR_EMBEDDINGS_ENDPOINT", "DINAR_EMBEDDINGS_MODEL", "WHOP_API_KEY", "WHOP_WEBHOOK_SECRET", "WHOP_COMPANY_ID"]) {
    assert.ok(WRITABLE_FIELDS.has(name), name);
  }
  for (const name of ["WHOP_ENABLED", "WHOP_ENVIRONMENT", "DINAR_WHOP_BILLING_ENABLED", "WHOP_BILLING_WEBHOOK_SECRET", "BDINAR_BLOCK_MODEL_CALLS", "DINAR_LIVE_PROVIDERS_ENABLED", "DINAR_HYBRID_SEARCH"]) {
    assert.equal(WRITABLE_FIELDS.has(name), false, name);
  }
  const whop = INTEGRATIONS.find((i) => i.id === "whop")!;
  assert.equal(whop.status, "CONFIGURABLE");
  for (const locked of ["WHOP_ENABLED", "WHOP_ENVIRONMENT", "DINAR_WHOP_BILLING_ENABLED"]) assert.ok(whop.lockedNames?.includes(locked), locked);
  assert.equal(checkFieldValue(WRITABLE_FIELDS.get("DINAR_EMBEDDINGS_ENDPOINT")!.field, "NVIDIA").ok, false);
  assert.equal(checkFieldValue(WRITABLE_FIELDS.get("WHOP_COMPANY_ID")!.field, "biz_abc123").ok, true);
});

test("field validation", () => {
  const f = (n: string) => WRITABLE_FIELDS.get(n)!.field;
  assert.equal(checkFieldValue(f("GOOGLE_OAUTH_CLIENT_ID"), "123-abc.apps.googleusercontent.com").ok, true);
  assert.equal(checkFieldValue(f("GOOGLE_OAUTH_CLIENT_ID"), "nope").ok, false);
  assert.equal(checkFieldValue(f("TWILIO_ACCOUNT_SID"), "AC" + "a".repeat(32)).ok, true);
  assert.equal(checkFieldValue(f("TWILIO_ACCOUNT_SID"), "AC123").ok, false);
  assert.equal(checkFieldValue(f("VITE_DINAR_MAP_STYLE_URL"), "http://x.test/s.json").ok, false);
  assert.equal(checkFieldValue(f("FIREBASE_SERVICE_ACCOUNT_JSON"), "{}").ok, false);
  assert.equal(checkFieldValue(f("GROQ_API_KEY"), "abc").warning !== undefined, true);
  const bad = checkFieldValue(f("DINAR_WEB_SEARCH_PROVIDER"), "EVIL");
  assert.equal(bad.ok, false);
  assert.doesNotMatch(bad.error!, /EVIL/);
});

test("runtime target: refuses anything that is not the Acceptance service", () => {
  assert.deepEqual(checkRuntimeTarget(okEnv), { ok: true });
  assert.equal(checkRuntimeTarget({ ...okEnv, DINAR_DEPLOYMENT_ENV: "production" }).ok, false);
  assert.equal(checkRuntimeTarget({ ...okEnv, RAILWAY_ENVIRONMENT_ID: "7269f58f-5e4e-49d7-86c5-8fdc4d443b32" }).ok, false);
  assert.equal(checkRuntimeTarget({ ...okEnv, RAILWAY_SERVICE_ID: "other" }).ok, false);
  assert.equal(checkRuntimeTarget({ ...okEnv, DINAR_SECRETS_SETUP_ENABLED: undefined }).ok, false);
  assert.equal(checkRuntimeTarget({ ...okEnv, DINAR_SECRETS_SETUP_RAILWAY_TOKEN: "" }).ok, false);
});

test("a token scoped to another environment never writes", async () => {
  const calls: string[] = [];
  const fake = (async (_u: string, init: RequestInit) => {
    const q = JSON.parse(String(init.body)).query as string;
    calls.push(q.includes("projectToken") ? "scope" : "write");
    return new Response(JSON.stringify({ data: { projectToken: { projectId: ACCEPTANCE_TARGET.projectId, environmentId: "7269f58f-5e4e-49d7-86c5-8fdc4d443b32" } } }), { status: 200 });
  }) as typeof fetch;
  await assert.rejects(installVariables({ GROQ_API_KEY: SECRET }, okEnv, fake), /TOKEN_SCOPE_NOT_ACCEPTANCE/);
  assert.deepEqual(calls, ["scope"]);
});

test("HTTP: owner-only, installs exactly the submitted names, never echoes or logs values", async () => {
  Object.assign(process.env, okEnv);
  const sent: unknown[] = [];
  const store: Record<string, string> = {};
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    if (!String(url).startsWith("https://backboard.railway.com/")) return realFetch(url, init);
    const body = JSON.parse(String(init.body));
    sent.push(body);
    assert.equal((init.headers as Record<string, string>)["Project-Access-Token"], TOKEN);
    if (body.query.includes("projectToken")) return new Response(JSON.stringify({ data: { projectToken: { projectId: ACCEPTANCE_TARGET.projectId, environmentId: ACCEPTANCE_TARGET.environmentId } } }));
    if (body.query.includes("variableCollectionUpsert")) {
      const input = body.variables.input;
      assert.equal(input.environmentId, ACCEPTANCE_TARGET.environmentId);
      assert.equal(input.serviceId, ACCEPTANCE_TARGET.serviceId);
      assert.equal(input.skipDeploys, true);
      assert.equal(input.replace, false);
      Object.assign(store, input.variables);
      return new Response(JSON.stringify({ data: { variableCollectionUpsert: true } }));
    }
    if (body.query.includes("variables(")) return new Response(JSON.stringify({ data: { variables: { ...store, SESSION_SECRET: "x" } } }));
    return new Response(JSON.stringify({ errors: [{ message: "unexpected" }] }));
  }) as typeof fetch;

  const out: string[] = [];
  const realWrite = process.stdout.write.bind(process.stdout);
  (process.stdout as { write: unknown }).write = (chunk: unknown, ...rest: unknown[]) => { out.push(String(chunk)); return (realWrite as (...a: unknown[]) => boolean)(chunk, ...rest); };

  const { default: router } = await import("../src/routes/secrets-setup");
  const app = express();
  app.use(express.json({ limit: "64kb" }));
  let actor: { id: string; role: string } | undefined;
  app.use((req, _res, next) => { (req as { actor?: unknown }).actor = actor; next(); });
  app.use("/api", router);
  const server = app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const post = (path: string, body: unknown) => realFetch(base + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  try {
    actor = { id: "admin-2", role: "ADMIN" };
    assert.equal((await realFetch(base + "/admin/secrets-setup")).status, 403, "an admin who is not the owner is refused");
    actor = { id: "owner-1", role: "ADMIN" };

    const bad = await post("/admin/secrets-setup/install", { integrationId: "groq", values: { GROQ_API_KEY: SECRET }, confirmTarget: "7269f58f-5e4e-49d7-86c5-8fdc4d443b32" });
    assert.equal(bad.status, 400, "production environment id as confirmation is refused");

    const foreign = await post("/admin/secrets-setup/install", { integrationId: "groq", values: { SESSION_SECRET: SECRET }, confirmTarget: ACCEPTANCE_TARGET.environmentId });
    assert.equal(foreign.status, 422);
    assert.doesNotMatch(await foreign.text(), /LEAKCANARY/);

    const deferred = await post("/admin/secrets-setup/install", { integrationId: "connect", values: { WHOP_API_KEY: SECRET }, confirmTarget: ACCEPTANCE_TARGET.environmentId });
    assert.equal(deferred.status, 400);

    const lockedSwitch = await post("/admin/secrets-setup/install", { integrationId: "whop", values: { WHOP_ENABLED: "true" }, confirmTarget: ACCEPTANCE_TARGET.environmentId });
    assert.equal(lockedSwitch.status, 422, "the Whop payment switch is never writable from this page");

    const ok = await post("/admin/secrets-setup/install", { integrationId: "groq", values: { GROQ_API_KEY: SECRET, DINAR_PUBLICATION_IMAGE_REVIEW: "" }, confirmTarget: ACCEPTANCE_TARGET.environmentId });
    const okText = await ok.text();
    assert.equal(ok.status, 200, okText);
    assert.doesNotMatch(okText, /LEAKCANARY/);
    assert.deepEqual(JSON.parse(okText).installed, ["GROQ_API_KEY"]);
    assert.deepEqual(Object.keys(store), ["GROQ_API_KEY"], "empty fields are left unchanged");

    const status = await realFetch(base + "/admin/secrets-setup");
    assert.equal(status.headers.get("cache-control"), "no-store");
    const statusText = await status.text();
    assert.doesNotMatch(statusText, /LEAKCANARY/);
    const groq = JSON.parse(statusText).integrations.find((i: { id: string }) => i.id === "groq");
    assert.equal(groq.state, "INSTALLED_IN_ACCEPTANCE", "installed is not the same as running or verified");

    const redeploy = await post("/admin/secrets-setup/redeploy", { confirmTarget: ACCEPTANCE_TARGET.environmentId });
    assert.equal(redeploy.status, 400, "redeploy needs the typed confirmation phrase");
  } finally {
    server.close();
    globalThis.fetch = realFetch;
    (process.stdout as { write: unknown }).write = realWrite;
  }
  assert.doesNotMatch(out.join(""), /LEAKCANARY/, "no secret or token in logs");
  for (const b of sent) assert.doesNotMatch(JSON.stringify(b), /railway-token/, "the Railway token travels only as a header");
});
