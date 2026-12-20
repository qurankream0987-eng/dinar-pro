/**
 * JassimAI Integration & Secrets Setup — owner-only intake that installs provider credentials
 * into Railway Acceptance environment variables. See lib/secrets-setup/* for the guards.
 * Responses never contain a submitted value; logs carry variable NAMES only.
 */
import { createHash } from "node:crypto";
import { Router, type RequestHandler } from "express";
import { z } from "zod";
import { requireAuth } from "../lib/auth";
import { logger } from "../lib/logger";
import { INTEGRATIONS, WRITABLE_FIELDS, checkFieldValue, type IntegrationSpec } from "../lib/secrets-setup/catalog";
import { ACCEPTANCE_TARGET, RailwayError, checkRuntimeTarget, installVariables, readInstalledNames, redeployAcceptance } from "../lib/secrets-setup/railway";
import { verifyIntegration } from "../lib/secrets-setup/verify";

const router = Router();

export function secretsOwnerIds(env: NodeJS.ProcessEnv = process.env): Set<string> {
  return new Set((env.DINAR_SECRETS_SETUP_OWNER_IDS ?? "").split(",").map((v) => v.trim()).filter(Boolean));
}
const requireSecretsOwner: RequestHandler = (req, res, next) => {
  const actor = req.actor;
  if (!actor || actor.role !== "ADMIN" || !secretsOwnerIds().has(actor.id)) {
    res.status(403).json({ error: "هذه الصفحة متاحة لمالك المنصة فقط", code: "OWNER_ONLY" });
    return;
  }
  next();
};
const noStore: RequestHandler = (_req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  next();
};

/** In-memory only (lost on restart): last install failure and last verification per integration. */
const lastFailure = new Map<string, { code: string; at: string }>();
const lastVerified = new Map<string, { ok: boolean; at: string; detail: string; fingerprint: string }>();

/** A non-reversible fingerprint of the RUNNING values, so a verification goes stale when values change. */
function runningFingerprint(spec: IntegrationSpec, env: NodeJS.ProcessEnv = process.env): string {
  const h = createHash("sha256");
  for (const f of spec.fields) h.update(`${f.name}=${env[f.name] ?? ""}\n`);
  return h.digest("hex").slice(0, 16);
}

type FieldState = { name: string; label: string; kind: string; required: boolean; options?: readonly string[]; format?: string; buildTime?: boolean; expectedPrefix?: string; installed: boolean; running: boolean };
type IntegrationState = "NOT_CONFIGURED" | "INSTALLED_IN_ACCEPTANCE" | "CONFIGURED_NOT_VERIFIED" | "VERIFIED" | "CONFIGURATION_FAILED";

function stateOf(spec: IntegrationSpec, fields: FieldState[]): IntegrationState {
  const required = fields.filter((f) => f.required);
  const relevant = required.length ? required : fields;
  if (lastFailure.has(spec.id)) return "CONFIGURATION_FAILED";
  if (!relevant.length || !relevant.every((f) => f.installed)) return "NOT_CONFIGURED";
  if (!relevant.every((f) => f.running)) return "INSTALLED_IN_ACCEPTANCE";
  const v = lastVerified.get(spec.id);
  if (v?.ok && v.fingerprint === runningFingerprint(spec)) return "VERIFIED";
  return "CONFIGURED_NOT_VERIFIED";
}

router.get("/admin/secrets-setup", requireAuth, requireSecretsOwner, noStore, async (_req, res) => {
  const target = checkRuntimeTarget();
  let installed: Map<string, boolean> | null = null;
  let railwayError: string | null = null;
  if (target.ok) {
    try { installed = await readInstalledNames(); } catch (e) { railwayError = e instanceof RailwayError ? e.code : "RAILWAY_READ_FAILED"; }
  }
  const integrations = INTEGRATIONS.map((spec) => {
    const fields: FieldState[] = spec.fields.map((f) => ({
      name: f.name, label: f.label, kind: f.kind, required: f.required, options: f.options, format: f.format,
      buildTime: f.buildTime, expectedPrefix: f.expectedPrefix,
      installed: installed?.get(f.name) === true,
      running: Boolean(process.env[f.name]?.trim()),
    }));
    const v = lastVerified.get(spec.id);
    return {
      id: spec.id, provider: spec.provider, purpose: spec.purpose, status: spec.status, need: spec.required10, cost: spec.paid,
      codeRefs: spec.codeRefs, callbacks: spec.callbacks ?? [], notes: spec.notes ?? [], lockedNames: spec.lockedNames ?? [], planned: spec.planned === true,
      canVerify: Boolean(spec.verify),
      fields,
      state: spec.status === "CONFIGURABLE" ? (installed ? stateOf(spec, fields) : null) : spec.status,
      lastFailure: lastFailure.get(spec.id) ?? null,
      lastVerification: v ? { ok: v.ok, at: v.at, detail: v.detail, current: v.fingerprint === runningFingerprint(spec) } : null,
    };
  });
  res.json({
    target: { ...ACCEPTANCE_TARGET, runtimeCheck: target.ok ? "OK" : target.reason },
    railwayError,
    integrations,
  });
});

const InstallBody = z.object({
  integrationId: z.string().min(1).max(64),
  values: z.record(z.string().min(1).max(128), z.string().max(20_000)),
  confirmTarget: z.literal(ACCEPTANCE_TARGET.environmentId),
}).strict();

router.post("/admin/secrets-setup/install", requireAuth, requireSecretsOwner, noStore, async (req, res) => {
  const parsed = InstallBody.safeParse(req.body);
  // zod issues can quote input: never forward them.
  if (!parsed.success) { res.status(400).json({ error: "طلب غير صالح", code: "BAD_REQUEST" }); return; }
  const { integrationId, values } = parsed.data;
  const spec = INTEGRATIONS.find((i) => i.id === integrationId);
  if (!spec || spec.status !== "CONFIGURABLE") { res.status(400).json({ error: "هذا التكامل غير قابل للإعداد من هنا", code: "NOT_CONFIGURABLE" }); return; }
  const target = checkRuntimeTarget();
  if (!target.ok) { res.status(409).json({ error: "البيئة الحالية ليست Acceptance المعتمدة أو أداة الإعداد غير مفعلة", code: target.reason }); return; }

  const accepted: Record<string, string> = {};
  const errors: Record<string, string> = {};
  const warnings: Record<string, string> = {};
  for (const [name, raw] of Object.entries(values)) {
    if (!raw.trim()) continue; // empty = leave unchanged
    const entry = WRITABLE_FIELDS.get(name);
    if (!entry || entry.integration.id !== spec.id) { errors[name] = "اسم متغير غير مسموح"; continue; }
    const check = checkFieldValue(entry.field, raw);
    if (!check.ok) { errors[name] = check.error!; continue; }
    if (check.warning) warnings[name] = check.warning;
    accepted[name] = raw.trim();
  }
  if (Object.keys(errors).length) { res.status(422).json({ error: "بعض الحقول غير صالحة", code: "INVALID_FIELDS", fieldErrors: errors }); return; }
  const names = Object.keys(accepted);
  if (!names.length) { res.status(400).json({ error: "لم تُدخل أي قيمة", code: "EMPTY" }); return; }

  try {
    await installVariables(accepted);
    const after = await readInstalledNames();
    const missing = names.filter((n) => after.get(n) !== true);
    if (missing.length) throw new RailwayError("NOT_PRESENT_AFTER_WRITE");
    lastFailure.delete(spec.id);
    lastVerified.delete(spec.id);
    logger.info({ event: "secrets_setup.installed", integration: spec.id, names, actor: req.actor!.id }, "variables installed in acceptance");
    res.json({
      state: "INSTALLED_IN_ACCEPTANCE", installed: names, warnings,
      needsRedeploy: true, buildTimeNames: names.filter((n) => n.startsWith("VITE_")),
    });
  } catch (e) {
    const code = e instanceof RailwayError ? e.code : "INSTALL_FAILED";
    lastFailure.set(spec.id, { code, at: new Date().toISOString() });
    logger.warn({ event: "secrets_setup.install_failed", integration: spec.id, names, code, actor: req.actor!.id }, "variable install failed");
    res.status(502).json({ state: "CONFIGURATION_FAILED", error: "تعذّر التثبيت في Railway Acceptance", code });
  }
});

const RedeployBody = z.object({ confirmTarget: z.literal(ACCEPTANCE_TARGET.environmentId), confirmPhrase: z.literal("REDEPLOY ACCEPTANCE") }).strict();
router.post("/admin/secrets-setup/redeploy", requireAuth, requireSecretsOwner, noStore, async (req, res) => {
  if (!RedeployBody.safeParse(req.body).success) { res.status(400).json({ error: "التأكيد مطلوب", code: "CONFIRMATION_REQUIRED" }); return; }
  const target = checkRuntimeTarget();
  if (!target.ok) { res.status(409).json({ error: "البيئة غير معتمدة", code: target.reason }); return; }
  try {
    await redeployAcceptance();
    logger.info({ event: "secrets_setup.redeploy", actor: req.actor!.id }, "acceptance redeploy requested");
    res.json({ requested: true });
  } catch (e) {
    res.status(502).json({ error: "تعذّر طلب إعادة النشر", code: e instanceof RailwayError ? e.code : "REDEPLOY_FAILED" });
  }
});

const VerifyBody = z.object({ integrationId: z.string().min(1).max(64), confirm: z.literal(true) }).strict();
router.post("/admin/secrets-setup/verify", requireAuth, requireSecretsOwner, noStore, async (req, res) => {
  const parsed = VerifyBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: "التأكيد مطلوب", code: "CONFIRMATION_REQUIRED" }); return; }
  const spec = INTEGRATIONS.find((i) => i.id === parsed.data.integrationId);
  if (!spec?.verify) { res.status(400).json({ error: "لا يوجد فحص آمن لهذا التكامل", code: "NO_SAFE_PROBE" }); return; }
  if (!checkRuntimeTarget().ok) { res.status(409).json({ error: "البيئة غير معتمدة", code: "TARGET" }); return; }
  const result = await verifyIntegration(spec.verify);
  const at = new Date().toISOString();
  lastVerified.set(spec.id, { ok: result.ok, at, detail: result.detail, fingerprint: runningFingerprint(spec) });
  logger.info({ event: "secrets_setup.verify", integration: spec.id, ok: result.ok, actor: req.actor!.id }, "provider verification");
  res.json({ ok: result.ok, detail: result.detail, at });
});

export default router;
// exported for tests
export const __test = { lastFailure, lastVerified };
