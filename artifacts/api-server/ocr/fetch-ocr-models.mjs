// Build-time download of the local OCR models (owner decision 2026-12-19: Arabic + English in the
// build). Pinned to one tesseract-ocr/tessdata commit and checked against sha256; nothing is fetched
// at request time. Usage: node fetch-ocr-models.mjs <target-directory>
//
// Two sets (ocr-models.json): `tessdata_best` (float models, ≈ 28 MB) for the native tesseract
// binary in catalog/ocr-native.ts, written to <target>/best; and `tessdata` (integer models,
// ≈ 26 MB) for the tesseract.js fallback, which aborts on float models (missing DotProductSSE).
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const manifest = JSON.parse(readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "ocr-models.json"), "utf8"));
const target = process.argv[2];
if (!target) throw new Error("usage: fetch-ocr-models.mjs <target-directory>");
mkdirSync(target, { recursive: true });

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
for (const set of manifest.sets) {
  const directory = path.join(target, set.directory);
  mkdirSync(directory, { recursive: true });
  for (const [file, expected] of Object.entries(set.files)) {
    const out = path.join(directory, file);
    if (existsSync(out) && sha256(readFileSync(out)) === expected) continue;
    const url = `https://raw.githubusercontent.com/${set.repository}/${set.commit}/${file}`;
    let bytes;
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        bytes = Buffer.from(await response.arrayBuffer());
        break;
      } catch (error) {
        if (attempt >= 4) throw new Error(`${file}: download failed (${error.message})`);
        await new Promise((resolve) => setTimeout(resolve, attempt * 2000));
      }
    }
    const actual = sha256(bytes);
    if (actual !== expected) throw new Error(`${file}: sha256 ${actual} does not match ${expected}`);
    writeFileSync(out, bytes);
    console.log(`ocr model ${set.directory}/${file}: ${bytes.length} bytes, sha256 ok`);
  }
}
