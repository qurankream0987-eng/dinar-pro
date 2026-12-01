/**
 * G5 Arabic Copy Glossary, Brand Guard & Jargon-Free UI unit tests (Task #18 & UI-14).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { UI_COPY, getUiCopy } from "../src/lib/ui-copy";
import { friendlyError } from "../src/lib/errors";

function flattenStrings(obj: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const val of Object.values(obj)) {
    if (typeof val === "string") out.push(val);
    else if (val && typeof val === "object") out.push(...flattenStrings(val as Record<string, unknown>));
  }
  return out;
}

test("G5.1 UI_COPY has full Arabic (RTL) and English (LTR) key parity with non-empty strings", () => {
  const arKeys = Object.keys(UI_COPY.ar).sort();
  const enKeys = Object.keys(UI_COPY.en).sort();
  assert.deepEqual(arKeys, enKeys);

  for (const section of ["actions", "states", "roles", "errors"] as const) {
    assert.deepEqual(
      Object.keys(UI_COPY.ar[section]).sort(),
      Object.keys(UI_COPY.en[section]).sort(),
      `key mismatch in ${section}`,
    );
  }

  for (const str of [...flattenStrings(UI_COPY.ar as unknown as Record<string, unknown>), ...flattenStrings(UI_COPY.en as unknown as Record<string, unknown>)]) {
    assert.ok(str.trim().length > 0, "copy value must not be empty");
  }

  assert.equal(getUiCopy("rtl").brand, "جاسم");
  assert.equal(getUiCopy("ltr").brand, "JassimAI");
});

test("G5.2 UI_COPY contains zero forbidden brand leaks or raw technical jargon", () => {
  const forbiddenBrand = /دينار|\bBDINAR\b|\bDINAR\b/i;
  const forbiddenJargon = /\b(?:HTTP|SQL|JSON|Zod|undefined|null|stack|409|500|postgres)\b/i;

  for (const str of [...flattenStrings(UI_COPY.ar as unknown as Record<string, unknown>), ...flattenStrings(UI_COPY.en as unknown as Record<string, unknown>)]) {
    assert.equal(forbiddenBrand.test(str), false, `Forbidden brand leak in UI_COPY: ${str}`);
    assert.equal(forbiddenJargon.test(str), false, `Raw technical jargon in UI_COPY: ${str}`);
  }
});

test("G5.3 friendlyError blocks technical internals and returns honest Arabic copy", () => {
  const sqlLeak = friendlyError(new Error("SQL syntax error near SELECT * FROM users"));
  assert.ok(!/SQL|SELECT/i.test(sqlLeak));
  assert.equal(sqlLeak, UI_COPY.ar.errors.generic);

  const authErr = friendlyError({ status: 401, message: "Unauthorized" });
  assert.equal(authErr, UI_COPY.ar.errors.sessionExpired);

  const netErr = friendlyError(new Error("Failed to fetch"));
  assert.equal(netErr, UI_COPY.ar.errors.network);
});

test("G5.4 docs/ui-glossary.md exists and documents brand, terms, actions, states, and dialect rules", () => {
  const glossaryPath = path.resolve(process.cwd(), "../../docs/ui-glossary.md");
  assert.ok(fs.existsSync(glossaryPath), "docs/ui-glossary.md must exist");
  const content = fs.readFileSync(glossaryPath, "utf8");
  assert.ok(content.includes("JassimAI"));
  assert.ok(content.includes("UI_COPY.actions"));
  assert.ok(content.includes("UI_COPY.states"));
  assert.ok(content.includes("Bidi"));
});
