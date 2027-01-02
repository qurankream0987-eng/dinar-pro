/** After a run: each journey's result, model calls, tokens and time, on the run's own page; for a failure, where it stopped. */
import { appendFileSync } from "node:fs";
import type { Reporter, TestCase, TestResult, TestStep } from "@playwright/test/reporter";
import { ACCOUNT, TARGET } from "./site";

type Cost = { calls: number; input: number; cached: number; output: number };
const MARK = { passed: "نجحت", failed: "فشلت", timedOut: "انتهى وقتها", skipped: "لم تُشغّل", interrupted: "توقفت" };

/** The named step it stopped in. */
const where = (steps: TestStep[]) => steps.filter((step) => step.category === "test.step" && step.error).map((step) => ` · ${step.title}`).join("");
/** The first line says what was expected; what the page held is left out, since the log is public. */
const reason = (result: TestResult) => {
  const error = result.errors[0];
  const line = error?.location?.line ? ` (${error.location.file.split("/").pop()}:${error.location.line})` : "";
  return (error?.message ?? result.status).replace(/\u001b\[[\d;]*m/g, "").split("\n")[0]!.replace(/\+?\d{7,}/g, "…").slice(0, 200) + line;
};

export default class CostReporter implements Reporter {
  private rows = new Map<string, string>();
  private total: Cost = { calls: 0, input: 0, cached: 0, output: 0 };
  private measured = false;
  private failures: string[] = [];

  onTestEnd(test: TestCase, result: TestResult) {
    const turns = JSON.parse(result.annotations.find((one) => one.type === "cost")?.description ?? "[]") as { ms: number; cost?: Cost }[];
    const sum = { calls: 0, input: 0, cached: 0, output: 0 };
    const known = turns.some((turn) => turn.cost);
    for (const { cost } of turns) for (const key of Object.keys(sum) as (keyof typeof sum)[]) sum[key] += cost?.[key] ?? 0;
    for (const key of Object.keys(sum) as (keyof typeof sum)[]) this.total[key] += sum[key];
    this.measured ||= known;
    if (result.status !== test.expectedStatus && result.status !== "skipped") this.failures.push(`- **${test.title}** (${test.parent.project()?.name})${where(result.steps)}: ${reason(result)}`);
    const slowest = turns.length ? (Math.max(...turns.map((turn) => turn.ms)) / 1000).toFixed(1) : "";
    const expected = test.expectedStatus === "failed" && result.status === "failed" ? "خلل معروف" : MARK[result.status];
    const cells = [test.title, test.parent.project()?.name === "phone" ? "هاتف" : "كمبيوتر", expected, turns.length || "", ...(known ? [sum.calls, sum.input, sum.cached, sum.output] : ["", "", "", ""]), slowest];
    this.rows.set(test.id, `| ${cells.join(" | ")} |`);
  }

  onEnd() {
    const { calls, input, cached, output } = this.total;
    const text = [
      `## رحلات جاسم على ${TARGET}`,
      "",
      "| الرحلة | المقاس | النتيجة | الرسائل | استدعاءات النموذج | توكنز الإدخال | منها مخزّنة | توكنز الإخراج | أبطأ رد (ثانية) |",
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
      ...this.rows.values(),
      "",
      this.measured ? `المجموع: ${calls} استدعاء، ${input} توكنز إدخال (منها ${cached} مخزّنة)، ${output} إخراج.` : "عدد الاستدعاءات والتوكنز غير متاح من هذا الموقع (DINAR_COST_REPORT غير مشغّل فيه).",
      ...(this.failures.length ? ["", "### أين توقفت", ...this.failures] : []),
      ...(ACCOUNT ? [] : ["", "رحلات الحساب لم تُشغّل: لا يوجد حساب تجربة في أسرار GitHub."]),
      "",
    ].join("\n");
    console.log(`\n${text}`);
    if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, text);
  }
}
