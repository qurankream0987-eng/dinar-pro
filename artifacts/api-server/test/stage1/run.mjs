/**
 * Bundles and runs the Stage 1 benchmark the same way test/run-benchmark.mjs does: no database
 * (dead loopback URL), a minimal environment, and no application or provider secrets. The live
 * mode needs nothing secret here: the session proxy injects the OpenRouter credential.
 *   node test/stage1/run.mjs plan|simulate|run
 */
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";

if (process.env.NODE_ENV === "production" || process.env.REPLIT_DEPLOYMENT !== undefined || process.env.RAILWAY_ENVIRONMENT !== undefined)
  throw new Error("The Stage 1 benchmark never runs in a deployment.");
mkdirSync(".test-build", { recursive: true });
await build({
  entryPoints: ["test/stage1/intelligence-benchmark.ts"],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: ".test-build/stage1-intelligence-benchmark.mjs",
  external: ["pg-native", "pino", "pino-http"],
  logLevel: "warning",
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
const DEAD_DATABASE = "postgresql://benchmark@127.0.0.1:1/dinar_test_benchmark_no_database?sslmode=disable";
const passthrough = ["PATH", "TMPDIR", "LANG", "LC_ALL", "TZ", "HTTPS_PROXY", "https_proxy", "NO_PROXY", "no_proxy", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE",
  "STAGE1_OUT", "STAGE1_MODELS", "STAGE1_REPS", "STAGE1_MAX_CALLS", "STAGE1_SPLITS", "STAGE1_PROVIDER", "STAGE1_CONCURRENCY", "STAGE1_MIN_INTERVAL_MS", "STAGE1_ONLY", "STAGE1_IMAGES"];
const env = Object.fromEntries(passthrough.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
Object.assign(env, { NODE_ENV: "development", DATABASE_URL: DEAD_DATABASE, DINAR_DEV_DATABASE_URL: DEAD_DATABASE, DINAR_BENCHMARK_ISOLATED: "1", NODE_USE_ENV_PROXY: "1" });
const result = spawnSync(process.execPath, [".test-build/stage1-intelligence-benchmark.mjs", ...process.argv.slice(2)], { stdio: "inherit", env });
process.exit(result.status ?? 1);
