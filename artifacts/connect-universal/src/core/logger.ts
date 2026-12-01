/**
 * Structured logging with mandatory redaction.
 *
 * Secrets are never passed to the logger in the first place; this layer is the second line of
 * defence: token-shaped values, Authorization headers, cookies and password fields are scrubbed
 * before anything is written.
 */
const SECRET_KEY = /(token|secret|password|passwd|api[-_]?key|authorization|cookie|verifier|code|ciphertext)/i;
const VALUE_PATTERNS: RegExp[] = [
  /\b(?:sk|pk|rk|ghp|gho|ghs|xox[baprs])_[A-Za-z0-9_\-]{10,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=\-]{8,}/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  /\b[A-Za-z0-9_-]{32,}={0,2}\b/g,
];

export function redactText(input: string): string {
  let output = input;
  for (const pattern of VALUE_PATTERNS) output = output.replace(pattern, "[redacted]");
  return output;
}

export function redact(value: unknown, depth = 0): unknown {
  if (depth > 6) return "[depth-limit]";
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      output[key] = SECRET_KEY.test(key) ? "[redacted]" : redact(item, depth + 1);
    }
    return output;
  }
  return value;
}

type Level = "debug" | "info" | "warn" | "error";

export interface Logger {
  debug(message: string, fields?: Record<string, unknown>): void;
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

export function createLogger(scope: string, enabled = process.env.CONNECT_LOG === "1"): Logger {
  const emit = (level: Level, message: string, fields?: Record<string, unknown>) => {
    if (level === "debug" && !enabled) return;
    const line = {
      at: new Date().toISOString(),
      level,
      scope,
      message: redactText(message),
      ...(fields ? { fields: redact(fields) } : {}),
    };
    const sink = level === "error" || level === "warn" ? console.error : console.log;
    sink(JSON.stringify(line));
  };
  return {
    debug: (m, f) => emit("debug", m, f),
    info: (m, f) => emit("info", m, f),
    warn: (m, f) => emit("warn", m, f),
    error: (m, f) => emit("error", m, f),
  };
}

export const silentLogger: Logger = { debug() {}, info() {}, warn() {}, error() {} };
