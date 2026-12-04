/**
 * P1 plan and calculation cards in the browser renderer. The server builds both (planSurface,
 * calculationSurface); these fixtures are exactly the shapes it emits. The renderer must show them
 * through the existing ComposedSurfaceView with no button, the total unverified (never gold), and
 * the plan's steps all pending. Run with the other surface tests (tsconfig.surfaces.json).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { parseComposedSurface } from "@workspace/api-zod/surface-composition";
import { ComposedSurfaceView } from "../src/features/ai/surface/ComposedSurface";

const render = (surface: unknown) =>
  renderToStaticMarkup(<Router ssrPath="/"><ComposedSurfaceView surface={surface} active onSend={() => {}} /></Router>);

const calculation = {
  version: 1, label: "حساب تقديري", size: "MEDIUM", tone: "NEUTRAL", testId: "calculation-card",
  sections: [
    { type: "header", title: "مصاريف الشقة الشهرية", badge: { label: "حساب تقديري", tone: "INFO" }, icon: "SPARKLE" },
    {
      type: "money",
      lines: [
        { label: "إيجار", value: "250 دينار", testId: "calculation-line-1" },
        { label: "كهرباء", value: "40 دينار", testId: "calculation-line-2" },
        { label: "على كل شخص (÷ 3)", value: "96.667 دينار", emphasis: "STRONG", testId: "calculation-share" },
      ],
      total: { label: "المجموع", value: "290 دينار", verified: false, testId: "calculation-total" },
      disclosure: "حساب تقديري من أرقامك أنت، جمعه جاسم: ليس سعرًا من جاسم ولا فاتورة ولا التزامًا بالدفع.",
    },
  ],
};

const plan = {
  version: 1, label: "خطة مقترحة", size: "MEDIUM", tone: "NEUTRAL", testId: "plan-card",
  sections: [
    { type: "header", title: "مشروع حلويات من البيت", subtitle: "أول بيع خلال شهر", badge: { label: "خطة مقترحة", tone: "INFO" }, icon: "SPARKLE" },
    { type: "timeline", label: "الخطوات", steps: [{ label: "حدد ثلاثة أصناف", state: "PENDING" }, { label: "احسب الكلفة", state: "PENDING", detail: "المواد والتغليف" }] },
    { type: "notice", tone: "INFO", text: "خطة مقترحة من جاسم: لم يُنفَّذ أي خطوة منها، وكل خطوة تحتاج طلبك أنت.", testId: "plan-notice" },
  ],
};

test("P1.1 calculation card renders the server total, unverified, with no button", () => {
  assert.ok(parseComposedSurface(calculation));
  const html = render(calculation);
  assert.ok(html.includes('data-testid="calculation-card"'));
  assert.ok(html.includes("290 دينار") && html.includes("96.667 دينار"));
  assert.ok(html.includes("ليس سعرًا من جاسم"));
  assert.ok(!html.includes("<button"), "no action of any kind");
  assert.ok(!html.includes('data-testid="illustrative-label"'), "a calculation is not labelled an example ad");
});

test("P1.2 plan card renders every step as pending, with no button", () => {
  assert.ok(parseComposedSurface(plan));
  const html = render(plan);
  assert.ok(html.includes('data-testid="plan-card"'));
  assert.ok(html.includes("حدد ثلاثة أصناف") && html.includes("احسب الكلفة"));
  assert.ok(!html.includes('data-state="DONE"'));
  assert.ok(html.includes("لم يُنفَّذ أي خطوة"));
  assert.ok(!html.includes("<button"));
});
