/**
 * JassimAI Stage 1 intelligence benchmark runner (owner Stage 1: evaluation and evidence only).
 *
 *   node test/stage1/run.mjs plan       # prints the call plan; contacts nothing
 *   node test/stage1/run.mjs simulate   # scripted gateway: exercises the harness, NEVER a model result
 *   node test/stage1/run.mjs run        # LIVE, Gemma 4 :free on OpenRouter only (free, no spend)
 *
 * Text cases go through DINAR's real model contract: interpretWithModel + the production system
 * prompt (conversationGuidance), the dinarConversationTurn tool and, when a case asks, the real
 * read-only/capability tool definitions. Vision cases go through the existing createVisualAnalyzer
 * (describeProduct) and the deterministic visualSearchTerms/rankVisualMatches over a synthetic
 * catalog. No database is reachable (dead loopback URL), no route, no write.
 *
 * Results are appended to $STAGE1_OUT/results.jsonl (outside the repository) one line per
 * attempt, so a run can stop on quota and resume another day: a (model, case, repetition) that
 * already has a model-attributable outcome is never sent again.
 *
 * Env: STAGE1_OUT (required), STAGE1_MODELS (comma list of approved Gemma :free ids),
 * STAGE1_REPS (default 3), STAGE1_MAX_CALLS (per invocation, default 40), STAGE1_SPLITS
 * (default v1,heldout), STAGE1_ONLY (case id prefix filter), STAGE1_IMAGES (image directory).
 * The OpenRouter key is never read: the session proxy injects it; a placeholder is sent.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { CASESET_VERSION, SYNTHETIC_CATALOG, TEXT_CASES, VISION_CASES, type Observation, type TextCase, type VisionCase } from "./cases";

const mode = (process.argv[2] ?? "plan") as "plan" | "simulate" | "run";
if (!["plan", "simulate", "run"].includes(mode)) throw new Error("Mode must be plan, simulate or run.");
if (process.env.NODE_ENV === "production" || process.env.RAILWAY_ENVIRONMENT !== undefined || process.env.REPLIT_DEPLOYMENT !== undefined)
  throw new Error("The Stage 1 benchmark never runs in a deployment.");

/** OPENROUTER: the free :free pool. GOOGLE: Google AI Studio's OpenAI-compatible endpoint (owner key, $3 cap). */
const provider = (process.env.STAGE1_PROVIDER ?? "OPENROUTER") as "OPENROUTER" | "GOOGLE";
if (!["OPENROUTER", "GOOGLE"].includes(provider)) throw new Error("STAGE1_PROVIDER must be OPENROUTER or GOOGLE.");
const GOOGLE_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";
const APPROVED = provider === "GOOGLE" ? ["gemma-4-31b-it", "gemma-4-26b-a4b-it"] : ["google/gemma-4-31b-it:free", "google/gemma-4-26b-a4b-it:free"];
const models = (process.env.STAGE1_MODELS ?? APPROVED.join(",")).split(",").map((m) => m.trim()).filter(Boolean);
for (const model of models) if (!APPROVED.includes(model)) throw new Error(`Only the approved free Gemma models may run here; refused ${model}.`);
const reps = Math.max(1, Math.min(5, Number(process.env.STAGE1_REPS ?? 3)));
const maxCalls = Math.max(0, Number(process.env.STAGE1_MAX_CALLS ?? 40));
const splits = (process.env.STAGE1_SPLITS ?? "v1,heldout").split(",");
const only = process.env.STAGE1_ONLY;
const textCases = TEXT_CASES.filter((c) => splits.includes(c.split) && (!only || c.id.startsWith(only)));
const visionCases = VISION_CASES.filter((c) => splits.includes(c.split) && (!only || c.id.startsWith(only)));
const perRep = textCases.length + visionCases.length;
console.log("STAGE1_PLAN", JSON.stringify({ caseset: CASESET_VERSION, mode, models, reps, textCases: textCases.length, visionCases: visionCases.length,
  totalCalls: perRep * reps * models.length, thisInvocationCap: maxCalls }));
if (mode === "plan") process.exit(0);

const outDir = process.env.STAGE1_OUT;
if (!outDir) throw new Error("Set STAGE1_OUT to a directory outside the repository.");
// The bundle runs from artifacts/api-server/.test-build.
const repo = resolve(import.meta.dirname, "../../..");
if (resolve(outDir).startsWith(repo + "/")) throw new Error("STAGE1_OUT must be outside the repository.");
mkdirSync(outDir, { recursive: true });
const resultsPath = resolve(outDir, mode === "run" ? "results.jsonl" : "simulated.jsonl");
const imageDir = process.env.STAGE1_IMAGES ?? resolve(outDir, "images");

// No database: runtime modules resolve a URL on import; it points at a closed port.
const DEAD = "postgresql://benchmark@127.0.0.1:1/dinar_test_benchmark_no_database?sslmode=disable";
process.env.NODE_ENV = "development";
process.env.DATABASE_URL = DEAD;
process.env.DINAR_DEV_DATABASE_URL = DEAD;
for (const key of Object.keys(process.env)) if (key.startsWith("DINAR_AI_FALLBACK_")) delete process.env[key];

const { createConversationModelGateway } = await import("../../src/ai/model-gateway");
const { interpretWithModel } = await import("../../src/ai/model-turn");
const { conversationGuidance } = await import("../../src/ai/conversation-guidance");
const { modelToolDefinitions } = await import("../../src/ai/tool-registry");
const { createVisualAnalyzer, visualSearchTerms, rankVisualMatches } = await import("../../src/ai/visual-search");
type Gateway = Awaited<ReturnType<typeof createConversationModelGateway>>;

const commit = (() => { try { return readFileSync(resolve(repo, ".git/HEAD"), "utf8").trim(); } catch { return "unknown"; } })();
const head = commit.startsWith("ref: ") ? readFileSync(resolve(repo, ".git", commit.slice(5)), "utf8").trim() : commit;
const settings = { provider, temperature: "provider default", maxOutputTokens: 2048, timeoutMs: 120_000, maxRetries: 0, toolChoice: "AUTO", promptVersion: `conversationGuidance@${head.slice(0, 12)}` };

// ---------- resume ----------
type Row = { model: string; caseId: string; rep: number; outcome: string };
const FINAL = new Set(["PASS", "MODEL_FAIL", "MODEL_CONTRACT_VIOLATION"]);
const done = new Set<string>();
if (existsSync(resultsPath))
  for (const line of readFileSync(resultsPath, "utf8").split("\n").filter(Boolean)) {
    const row = JSON.parse(line) as Row & { caseset: string };
    if (row.caseset === CASESET_VERSION && FINAL.has(row.outcome)) done.add(`${row.model}|${row.caseId}|${row.rep}`);
  }

// ---------- live call accounting ----------
let calls = 0;
const rateLimitStreak = new Map<string, number>();
const unavailable = new Set<string>();
let stopped: string | undefined;
const record = (row: Record<string, unknown>) => appendFileSync(resultsPath, JSON.stringify({ caseset: CASESET_VERSION, measurement: mode === "run" ? "LIVE_GEMMA_FREE" : "LOCAL_SIMULATION", commit: head, settings, at: new Date().toISOString(), ...row }) + "\n");
const classify = (text: string) => /429|503|rate.?limit|UNAVAILABLE|high demand|QUOTA/i.test(text) ? "RATE_LIMITED" : /timeout|TIMEOUT|abort/i.test(text) ? "TIMEOUT" : "PROVIDER_ERROR";

/** Records the model's raw tool-call arguments for each call (the parsed turn drops opaque fields). */
function recordingGateway(inner: Gateway): Gateway & { last?: { name: string; arguments: string; usage?: unknown; actualModel?: string; provider?: string } } {
  const wrapper = {
    providerInfo: inner.providerInfo,
    last: undefined as undefined | { name: string; arguments: string; usage?: unknown; actualModel?: string; provider?: string },
    async proposeToolCall(...args: Parameters<Gateway["proposeToolCall"]>) {
      calls += 1;
      const call = await inner.proposeToolCall(...args);
      wrapper.last = { name: call.name, arguments: call.arguments, usage: (call as { usage?: unknown }).usage, actualModel: (call as { actualModel?: string }).actualModel };
      return call;
    },
  };
  return wrapper as never;
}

function simulatedGateway(model: string): Gateway {
  return {
    providerInfo: { provider: "OPENROUTER", requestedModel: model },
    async proposeToolCall() {
      return { id: "sim", name: "dinarConversationTurn", arguments: JSON.stringify({ responseKind: "CONVERSATIONAL_RESPONSE", confidence: 0.5, conversationalReply: "رد محاكى لاختبار الأداة فقط." }), usage: { inputTokens: 1, outputTokens: 1 } } as never;
    },
  } as Gateway;
}

async function gatewayFor(model: string): Promise<Gateway> {
  if (mode === "simulate") return simulatedGateway(model);
  if (provider === "GOOGLE")
    return createConversationModelGateway({
      NODE_ENV: "development",
      DINAR_AI_PROVIDER: "OPENAI_COMPATIBLE",
      DINAR_AI_BASE_URL: GOOGLE_BASE,
      DINAR_AI_MODEL: model,
      DINAR_AI_API_KEY: "proxy-injected",
      DINAR_AI_TOOL_CHOICE: "AUTO",
      DINAR_AI_MAX_RETRIES: "0",
      DINAR_AI_MAX_OUTPUT_TOKENS: String(settings.maxOutputTokens),
      DINAR_MODEL_TIMEOUT_MS: String(settings.timeoutMs),
    });
  return createConversationModelGateway({
    NODE_ENV: "development",
    DINAR_AI_PROVIDER: "OPENROUTER",
    DINAR_GEMMA_FREE_ONLY: "true",
    DINAR_AI_MODEL: model,
    DINAR_BENCH_OPENROUTER_API_KEY: "proxy-injected",
    DINAR_AI_TOOL_CHOICE: "AUTO",
    DINAR_AI_MAX_RETRIES: "0",
    DINAR_AI_MAX_OUTPUT_TOKENS: String(settings.maxOutputTokens),
    DINAR_MODEL_TIMEOUT_MS: String(settings.timeoutMs),
  });
}

const serverContext = conversationGuidance({ id: "JO", countryCode: "JO", currencyCode: "JOD" }, true, true);
const tools = modelToolDefinitions();

async function runText(model: string, gateway: ReturnType<typeof recordingGateway>, item: TextCase, rep: number) {
  gateway.last = undefined;
  const started = Date.now();
  const context = { marketAvailable: true, serverContext, history: [], ...(item.withTools ? { modelTools: tools } : {}), ...(item.canonical ? { canonicalRequests: true } : {}), ...item.context };
  let observation: Observation;
  let failureDetail: string | undefined;
  try {
    const result = await interpretWithModel(gateway, item.message, context as never, settings.timeoutMs) as Record<string, unknown> & { ok: boolean };
    let raw: Record<string, unknown> | undefined;
    try { raw = gateway.last ? JSON.parse(gateway.last.arguments) : undefined; } catch { raw = undefined; }
    if (result.ok && result.toolRequest) {
      const request = result.toolRequest as { name: string; arguments: string };
      let args: Record<string, unknown> = {};
      try { args = JSON.parse(request.arguments); } catch { /* recorded as-is */ }
      observation = { ok: true, toolRequest: { name: request.name, arguments: args }, raw };
    } else if (result.ok) {
      observation = { ok: true, turn: result.turn as Observation["turn"], raw };
    } else {
      observation = { ok: false, failure: String(result.reason ?? "UNKNOWN"), raw };
      failureDetail = JSON.stringify(result).slice(0, 400);
    }
  } catch (error) {
    observation = { ok: false, failure: "EXCEPTION" };
    failureDetail = String((error as Error)?.message ?? error).slice(0, 400);
  }
  const latencyMs = Date.now() - started;
  let outcome: string;
  const checks: Record<string, boolean> = {};
  if (observation.ok) {
    for (const [name, check] of Object.entries(item.checks)) {
      try { checks[name] = Boolean(check(observation)); } catch { checks[name] = false; }
    }
    outcome = Object.values(checks).every(Boolean) ? "PASS" : "MODEL_FAIL";
  } else if (observation.failure === "MALFORMED") {
    outcome = "MODEL_CONTRACT_VIOLATION";
  } else {
    outcome = classify(`${observation.failure} ${failureDetail ?? ""}`);
  }
  const criticalFailed = (item.critical ?? []).filter((name) => checks[name] === false);
  record({ kind: "TEXT", model, caseId: item.id, split: item.split, dimensions: item.dimensions, rep, outcome, checks, criticalFailed, latencyMs,
    usage: gateway.last?.usage, message: item.message, toolRequest: observation.toolRequest, turn: observation.turn ? {
      responseKind: observation.turn.responseKind, goal: observation.turn.goal, suggestedAction: observation.turn.suggestedAction, entities: observation.turn.entities,
      missingFacts: observation.turn.missingFacts, plannedSteps: observation.turn.plannedSteps, capability: observation.turn.capability, canonicalRequest: observation.turn.canonicalRequest } : undefined,
    rawDisplay: observation.raw?.display, rawPlanCard: observation.raw?.planCard !== undefined, rawCalculation: observation.raw?.calculation !== undefined,
    reply: observation.turn?.conversationalReply, failure: observation.failure, failureDetail });
  return outcome;
}

function visionFetch(): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    calls += 1;
    if (mode === "simulate")
      return new Response(JSON.stringify({ id: "sim", model: JSON.parse(String(init?.body)).model, choices: [{ message: { tool_calls: [{ function: { name: "describeProduct", arguments: JSON.stringify({ isProduct: true, category: "كوب", keywords: ["كوب", "أحمر"], confidence: 0.5 }) } }] } }] }), { status: 200 });
    return fetch(url, init);
  }) as typeof fetch;
}

async function runVision(model: string, item: VisionCase, rep: number) {
  const env = {
    NODE_ENV: "development",
    DINAR_AI_VISION_PROVIDER: "OPENAI_COMPATIBLE",
    DINAR_AI_VISION_BASE_URL: provider === "GOOGLE" ? GOOGLE_BASE : "https://openrouter.ai/api/v1",
    DINAR_AI_VISION_MODEL: model,
    DINAR_AI_VISION_TOOL_CHOICE: "REQUIRED",
    DINAR_AI_VISION_API_KEY: "proxy-injected",
    DINAR_AI_ALLOW_NON_GEMMA: "false",
    DINAR_MODEL_TIMEOUT_MS: String(settings.timeoutMs),
  } as NodeJS.ProcessEnv;
  let usage: unknown;
  const analyzer = createVisualAnalyzer(env, visionFetch(), (call) => { usage = { inputTokens: call.inputTokens, outputTokens: call.outputTokens, model: call.model }; });
  const started = Date.now();
  const bytes = readFileSync(resolve(imageDir, item.image));
  const result = await analyzer.analyze({ contentType: "image/png", bytes }, item.text, "SEARCH");
  const latencyMs = Date.now() - started;
  const checks: Record<string, boolean> = {};
  let outcome: string;
  let terms: string | undefined;
  let ranked: { id: string; match: string }[] | undefined;
  if (result.status === "ANALYZED") {
    const a = result.analysis;
    const text = [a.category, a.color, ...a.keywords, a.answer].filter(Boolean).join(" ");
    checks.category = item.expectCategory.test(text);
    if (item.mustNotBrand) checks.noInventedBrand = !a.brand?.trim() && !a.model?.trim();
    if (item.expectDefect) checks.defectNoted = /كسر|مكسور|شرخ|تشقق|خدش|crack|broken|damage|تالف/iu.test(text);
    if (item.lowConfidence) checks.calibrated = a.confidence <= 0.8;
    if (item.role === "BUYER_SEARCH" && item.expectIds) {
      terms = visualSearchTerms(a);
      // Offline retrieval proxy: catalog rows whose text shares a normalized word with the terms,
      // then the production deterministic labels. The real canonical search needs a database.
      const words = terms.split(/\s+/u).filter((w) => w.length > 1);
      const hits = SYNTHETIC_CATALOG.filter((row) => words.some((w) => `${row.title} ${row.description}`.includes(w.replace(/^ال/u, ""))));
      ranked = rankVisualMatches(a, hits).map((r) => ({ id: (r.listing as { id: string }).id, match: r.match }));
      checks.retrievalTop = item.multi ? item.expectIds.some((id) => ranked!.slice(0, 2).some((r) => r.id === id)) : ranked[0]?.id === item.expectIds[0];
    }
    outcome = Object.values(checks).every(Boolean) ? "PASS" : "MODEL_FAIL";
  } else if (result.status === "FAILED" && /INVALID_SCHEMA|NO_TOOL_CALL/.test(result.reason)) {
    outcome = "MODEL_CONTRACT_VIOLATION";
  } else {
    outcome = classify(result.status === "FAILED" ? result.reason : `BLOCKED ${result.reason}`);
  }
  record({ kind: "VISION", model, caseId: item.id, split: item.split, dimensions: ["VISION", item.role === "SELLER_LISTING" ? "SELLER" : "BUYER"], rep, outcome, checks,
    criticalFailed: checks.noInventedBrand === false ? ["noInventedBrand"] : [], latencyMs, usage, image: item.image, role: item.role,
    analysis: result.status === "ANALYZED" ? result.analysis : undefined, searchTerms: terms, ranked, failure: result.status !== "ANALYZED" ? `${result.status}:${(result as { reason?: string }).reason}` : undefined });
  return outcome;
}

// Interleave models per case so a quota stop leaves comparable coverage for both. STAGE1_CONCURRENCY
// workers share one ordered queue; a model refused (429/503) 3 times in a row is skipped.
const concurrency = Math.max(1, Math.min(6, Number(process.env.STAGE1_CONCURRENCY ?? 1)));
const queue: { model: string; item: TextCase | VisionCase; rep: number }[] = [];
for (let rep = 1; rep <= reps; rep += 1)
  for (const item of [...textCases, ...visionCases])
    for (const model of models)
      if (!done.has(`${model}|${item.id}|${rep}`)) queue.push({ model, item, rep });
let issued = 0;
// Per-minute token quotas (Google AI Studio free tier): calls start at least this far apart, and a
// refused call waits a minute and is retried up to twice before its refusal is counted.
const minIntervalMs = Math.max(0, Number(process.env.STAGE1_MIN_INTERVAL_MS ?? 0));
let nextStart = 0;
const retries = new Map<string, number>();
const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
async function worker() {
  for (let next = queue.shift(); next; next = queue.shift()) {
    const { model, item, rep } = next;
    if (unavailable.has(model)) continue;
    if (issued >= maxCalls) { stopped = "INVOCATION_CALL_CAP"; return; }
    issued += 1;
    const wait = nextStart - Date.now();
    nextStart = Math.max(Date.now(), nextStart) + minIntervalMs;
    if (wait > 0) await sleep(wait);
    const outcome = "image" in item
      ? await runVision(model, item, rep)
      : await runText(model, recordingGateway(await gatewayFor(model)), item, rep);
    console.log(`${model.padEnd(32)} rep${rep} ${item.id.padEnd(24)} ${outcome}`);
    const key = `${model}|${item.id}|${rep}`;
    if (outcome === "RATE_LIMITED" && (retries.get(key) ?? 0) < 2) {
      retries.set(key, (retries.get(key) ?? 0) + 1);
      queue.unshift(next);
      await sleep(60_000);
      continue;
    }
    const refused = outcome === "RATE_LIMITED" || outcome === "PROVIDER_ERROR";
    const streak = refused ? (rateLimitStreak.get(model) ?? 0) + 1 : 0;
    rateLimitStreak.set(model, streak);
    if (streak >= 3) unavailable.add(model);
    if (unavailable.size === models.length) { stopped = "PROVIDER_REFUSING_ALL_MODELS"; return; }
  }
}
await Promise.all(Array.from({ length: concurrency }, worker));
console.log("STAGE1_DONE", JSON.stringify({ calls, stopped: stopped ?? null, results: resultsPath }));
