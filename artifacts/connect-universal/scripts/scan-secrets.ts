/**
 * Secret scan for the package tree.
 *
 *   bun run secrets
 *
 * Prints file:line and a rule name only — never the matched value. `.env` files are not read at all;
 * their existence is reported so the operator knows whether a local vault key is present.
 */
import { readdir, readFile, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SKIP = new Set(["node_modules", ".git", "data", ".recon", "coverage", "bun.lock"]);

const PATTERNS: { name: string; pattern: RegExp }[] = [
  { name: "private-key", pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: "openai-key", pattern: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: "github-token", pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: "slack-token", pattern: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: "aws-key", pattern: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "jwt", pattern: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { name: "bearer-literal", pattern: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}\b/ },
];

async function collect(dir: string, files: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir)) {
    if (SKIP.has(entry) || entry.startsWith(".env")) continue;
    const full = join(dir, entry);
    const info = await stat(full);
    if (info.isDirectory()) await collect(full, files);
    else if (info.isFile() && info.size < 2_000_000) files.push(full);
  }
  return files;
}

const files = await collect(ROOT);
const hits: { file: string; line: number; rule: string }[] = [];
for (const file of files) {
  if (/\.(?:png|jpg|jpeg|webp|gif|ico|db|lock)$/i.test(file)) continue;
  const text = await readFile(file, "utf8");
  const lines = text.split("\n");
  for (const rule of PATTERNS) {
    lines.forEach((line, index) => {
      if (rule.pattern.test(line)) hits.push({ file: relative(ROOT, file).split(sep).join("/"), line: index + 1, rule: rule.name });
    });
  }
}

const envFiles: string[] = [];
try {
  for (const entry of await readdir(ROOT)) if (entry.startsWith(".env") && entry !== ".env.example") envFiles.push(entry);
} catch {
  // An empty or unreadable directory is not a failure.
}

if (hits.length) {
  for (const hit of hits) console.error(`${hit.file}:${hit.line} ${hit.rule}`);
  console.error(`\n${hits.length} potential secret(s)`);
  process.exit(1);
}
console.log(
  JSON.stringify(
    {
      scannedFiles: files.length,
      patterns: PATTERNS.length,
      findings: 0,
      localEnvFilesPresent: envFiles.length,
    },
    null,
    2,
  ),
);
