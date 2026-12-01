/**
 * A small, dependency-free static check for the rules this package must not break.
 *
 *   bun run lint
 *
 * This is not a general-purpose linter: it enforces the security invariants that would otherwise
 * be caught only in review (no eval, no shelling out, no direct outbound fetch outside the pinned
 * client, no secrets in source, no unresolved TODO in shipped code).
 */
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SKIP = new Set(["node_modules", ".git", "data", ".recon", "coverage"]);

interface Rule {
  name: string;
  pattern: RegExp;
  scope: "src" | "all";
  allow?: string[];
  message: string;
}

const RULES: Rule[] = [
  {
    name: "no-eval",
    pattern: /\beval\s*\(|new\s+Function\s*\(/,
    scope: "all",
    message: "لا يُسمح بتقييم كود ديناميكي",
  },
  {
    name: "no-child-process",
    pattern: /node:child_process|\bexecSync\s*\(/,
    scope: "all",
    message: "لا يُسمح بتشغيل أوامر نظام من داخل Connect",
  },
  {
    name: "no-console-in-src",
    pattern: /console\.(?:log|error|warn)\s*\(/,
    scope: "src",
    allow: ["src/core/logger.ts"],
    message: "السجلات تمر عبر logger المُنقّى فقط",
  },
  {
    name: "outbound-http-only-in-client",
    pattern: /\bfetch\s*\(/,
    scope: "src",
    allow: [],
    message: "كل اتصال خارجي يمر عبر SafeHttpClient (حماية SSRF)",
  },
  {
    name: "no-unresolved-todo",
    pattern: /\b(?:TODO|FIXME|XXX)\b/,
    scope: "src",
    message: "لا تُترك وظيفة أساسية كـTODO",
  },
  {
    name: "no-explicit-any",
    pattern: /:\s*any\b|\bas\s+any\b/,
    scope: "src",
    message: "استخدم نوعًا صريحًا بدل any",
  },
  {
    name: "no-hardcoded-secret",
    pattern: /(?:sk-[A-Za-z0-9]{16,}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16})/,
    scope: "all",
    message: "لا مفاتيح داخل الشيفرة",
  },
];

async function collect(dir: string, files: string[] = []): Promise<string[]> {
  for (const entry of await readdir(dir)) {
    if (SKIP.has(entry)) continue;
    const full = join(dir, entry);
    const info = await import("node:fs/promises").then((fs) => fs.stat(full));
    if (info.isDirectory()) await collect(full, files);
    else if (info.isFile() && full.endsWith(".ts")) files.push(full);
  }
  return files;
}

const files = await collect(ROOT);
const violations: { file: string; line: number; rule: string; message: string }[] = [];

for (const file of files) {
  const relativePath = relative(ROOT, file).split(sep).join("/");
  // The rule table itself contains the patterns it looks for.
  if (relativePath === "scripts/lint.ts") continue;
  const text = await readFile(file, "utf8");
  const lines = text.split("\n");
  for (const rule of RULES) {
    if (rule.scope === "src" && !relativePath.startsWith("src/")) continue;
    if (rule.allow?.includes(relativePath)) continue;
    lines.forEach((line, index) => {
      if (rule.pattern.test(line)) {
        violations.push({ file: relativePath, line: index + 1, rule: rule.name, message: rule.message });
      }
    });
  }
}

if (violations.length) {
  for (const violation of violations) {
    console.error(`${violation.file}:${violation.line} [${violation.rule}] ${violation.message}`);
  }
  console.error(`\n${violations.length} violation(s)`);
  process.exit(1);
}
console.log(JSON.stringify({ files: files.length, rules: RULES.length, violations: 0 }, null, 2));
