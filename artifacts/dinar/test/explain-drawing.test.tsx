// Explanatory drawings: only the closed shape is drawn, boxes never overlap, and text stays text.
import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AnswerCard } from "../src/features/ai/AnswerCards";
import { type Drawing, layoutDrawing, parseDrawing, WIDTH } from "../src/features/ai/explain-drawing";

(globalThis as any).React = React;
const named = (count: number, text = "خطوة قصيرة هنا") => Array.from({ length: count }, (_, index) => ({ text: `${text} ${index}`, note: "ملاحظة تضيف حقيقة واحدة" }));
const draw = (raw: unknown) => parseDrawing(raw) as Drawing;

test("no kind or size overlaps its boxes or leaves the picture", () => {
  const long = "عبارة طويلة نسبيا لوصف جزء واحد من الفكرة كلها";
  const cases: unknown[] = [];
  for (const text of ["قصير", long])
    for (let count = 2; count <= 10; count += 1)
      for (const kind of ["STEPS", "CYCLE", "PARTS", "LAYERS", "TREE", "FLOW"])
        cases.push({ kind, title: "عنوان", center: "المركز", nodes: named(count, text), links: Array.from({ length: count - 1 }, (_, index) => [Math.floor(index / 3), index + 1, "نعم"]) });
  for (const raw of cases) {
    const layout = layoutDrawing(draw(raw));
    const name = JSON.stringify(raw).slice(0, 60) + ` ${(raw as any).nodes.length}`;
    layout.boxes.forEach((a, index) => {
      assert.ok(a.x >= 0 && a.x + a.w <= WIDTH && a.y >= layout.top! && a.y + a.h <= layout.top! + layout.height, `inside: ${name}`);
      for (const b of layout.boxes.slice(index + 1))
        assert.ok(a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y, `overlap: ${name}`);
    });
  }
});

test("a flow that loops, skips a row or leaves a part out becomes numbered steps", () => {
  const nodes = named(4);
  assert.equal(layoutDrawing(draw({ kind: "FLOW", nodes, links: [[0, 1], [0, 2], [1, 3]] })).asSteps, false);
  for (const links of [[[0, 1], [1, 0]], [[0, 1], [1, 2], [0, 2], [2, 3]], [[0, 1]], []]) assert.equal(layoutDrawing(draw({ kind: "FLOW", nodes, links })).asSteps, true);
});

test("anything outside the shape is refused or dropped", () => {
  assert.equal(parseDrawing({ kind: "SVG", nodes: named(3) }), undefined);
  assert.equal(parseDrawing({ kind: "STEPS", nodes: named(1) }), undefined);
  assert.equal(parseDrawing({ kind: "STEPS", nodes: named(11) }), undefined);
  assert.equal(parseDrawing({ kind: "STEPS", nodes: [{ text: "أ" }, {}] }), undefined, "an unreadable part would shift the links");
  const parsed = draw({ kind: "flow", svg: "<svg/>", nodes: [{ text: "أ", href: "javascript:x", color: "red" }, "ب"], links: [[0, 1], [0, 9], [1, 1], ["0", 1]] });
  assert.deepEqual(parsed, { kind: "FLOW", nodes: [{ text: "أ" }, { text: "ب" }], links: [{ from: 0, to: 1 }] });
});

test("the card draws escaped text and describes itself", () => {
  const html = renderToStaticMarkup(<AnswerCard language="dinar-drawing" code={JSON.stringify({ kind: "FLOW", title: "قرار", nodes: ["<script>x</script>", "نشتري"], links: [[0, 1, "نعم"]] })} />);
  assert.match(html, /role="img"/);
  assert.match(html, /aria-label="قرار: /);
  assert.ok(!html.includes("<script"));
  assert.match(renderToStaticMarkup(<AnswerCard language="dinar-drawing" code='{"kind":"STEPS","nodes":[' />), /answer-card-pending/);
});
