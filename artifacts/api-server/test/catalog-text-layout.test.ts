/**
 * Layout unit tests: presentation-form folding, right-to-left ordering of glyph runs, and the
 * wide-gap cell split the table reader depends on. No PDF, no database — pure functions.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { joinLineRuns, normalizeArabicText, reconstructLines, splitCells, type PositionedRun } from "../src/catalog/text-layout";

const run = (text: string, x: number, width = 9, height = 10): PositionedRun => ({ text, x, y: 100, width, height });

test("presentation forms fold to base letters and Arabic digits to Latin", () => {
  assert.equal(normalizeArabicText("ﻛﺘﺎﺑﺔ"), "كتابة");
  assert.equal(normalizeArabicText("١٢٣"), "123");
  assert.equal(normalizeArabicText("  سعر   المنتج  "), "سعر المنتج");
  assert.equal(normalizeArabicText("كتـــاب"), "كتاب");
});

test("Arabic glyph runs are joined from the rightmost glyph leftwards", () => {
  // Chrome writes Arabic as one glyph per item, laid out visually: the first letter of the word is
  // the rightmost run. Reading them right-to-left must restore the logical word.
  const line = joinLineRuns([run("د", 160), run("ي", 150), run("و", 140), run("ا", 130), run("ن", 120)]);
  assert.equal(line, "ديوان");
});

test("a word gap becomes one space, a glyph gap does not", () => {
  const tight = joinLineRuns([run("ك", 50), run("ت", 40), run("ا", 30), run("ب", 20)]);
  assert.equal(tight, "كتاب");
  const spaced = joinLineRuns([run("كتاب", 60, 40), run("جديد", 10, 35)]);
  assert.equal(spaced, "كتاب جديد");
});

test("Latin text keeps its own direction", () => {
  const line = joinLineRuns([run("Classic", 20, 40), run("Burger", 75, 40)]);
  assert.equal(line, "Classic Burger");
});

test("runs on one baseline become one line; a lower baseline starts a new one", () => {
  const lines = reconstructLines([
    run("السعر", 200, 30),
    run("2.500", 100, 25),
    { ...run("المنتج", 200, 30), y: 70 },
  ]);
  assert.equal(lines.length, 2);
  assert.equal(lines[0]?.text, "السعر 2.500");
  assert.equal(lines[0]?.rtl, true);
  assert.equal(lines[1]?.text, "المنتج");
});

test("a wide gap splits a table row into cells", () => {
  const [line] = reconstructLines([run("برغر كلاسيك", 200, 60), run("2.500", 60, 25)]);
  assert.ok(line);
  const cells = splitCells(line);
  assert.equal(cells.length, 2);
  assert.deepEqual(cells.map((cell) => cell.text).sort(), ["2.500", "برغر كلاسيك"].sort());
});
