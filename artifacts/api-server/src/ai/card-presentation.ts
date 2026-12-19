/**
 * Flexible cards: the two things the model may shape about a card without supplying any fact.
 *   1. presentation — the arrangement of cards that already exist (image size, price position,
 *      density, details placement). Applied to the conversation's latest results or seller draft
 *      by display-interaction.ts; the fields themselves stay the server's.
 *   2. illustration — an explicit example the user asked for. It becomes a composed surface marked
 *      `illustrative`: header with a permanent «مثال توضيحي» badge, the model's sample text, and a
 *      notice that it is not a real listing. No image, link, price authority or action is possible
 *      (the schema refuses them), so a mockup can never be bought, published or paid.
 */
import { z } from "zod";
import { ComposedSurfaceSchema, type ComposedSurface } from "@workspace/api-zod/surface-composition";

export const IllustrationSchema = z.object({
  title: z.string().trim().min(1).max(120),
  subtitle: z.string().trim().min(1).max(200).optional(),
  fields: z.array(z.object({ label: z.string().trim().min(1).max(60), value: z.string().trim().min(1).max(100) }).strict()).max(8).optional(),
  body: z.string().trim().min(1).max(500).optional(),
}).strict();

export const ILLUSTRATION_NOTICE = "مثال توضيحي من جاسم، وليس إعلانًا حقيقيًا: لا يمكن شراؤه أو نشره، والقيم فيه للتوضيح فقط.";

/** A model illustration → a validated illustrative surface, or undefined (ignored whole). */
export function illustrationSurface(raw: unknown): ComposedSurface | undefined {
  const parsed = IllustrationSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const { title, subtitle, fields, body } = parsed.data;
  const surface = ComposedSurfaceSchema.safeParse({
    version: 1,
    label: "مثال توضيحي",
    size: "MEDIUM",
    tone: "NEUTRAL",
    testId: "illustrative-card",
    illustrative: true,
    sections: [
      { type: "header", title, ...(subtitle ? { subtitle } : {}), badge: { label: "مثال توضيحي", tone: "INFO" }, icon: "SPARKLE" },
      ...(fields?.length ? [{ type: "facts", rows: fields.map((field) => ({ label: field.label, value: field.value })) }] : []),
      ...(body ? [{ type: "text", text: body }] : []),
      { type: "notice", tone: "INFO", text: ILLUSTRATION_NOTICE, testId: "illustrative-notice" },
    ],
  });
  return surface.success ? surface.data : undefined;
}

// ─── Plan and calculation cards (P1) ────────────────────────────────────────
//
// Two more things the model may shape without supplying a fact the server owns:
//   3. plan — ordered steps toward the user's goal. Shown as a proposed timeline in which no step
//      has happened; it carries no action, so nothing runs from the card.
//   4. calculation — arithmetic on numbers the user wrote in this message. The model only names the
//      lines; every number must appear in the user's own words, and the server does the sum. The
//      total is never "verified": it is the user's figures added up, not a price from JassimAI.
// Neither is shown in a commercial turn (orders, listings and payments have their own cards).

export const PlanSchema = z.object({
  title: z.string().trim().min(1).max(120),
  goal: z.string().trim().min(1).max(200).optional(),
  steps: z.array(z.object({
    title: z.string().trim().min(1).max(160),
    detail: z.string().trim().min(1).max(200).optional(),
  }).strict()).min(2).max(8),
}).strict();

export const PLAN_NOTICE = "خطة مقترحة من جاسم: لم يُنفَّذ أي خطوة منها، وكل خطوة تحتاج طلبك أنت.";

/** A model plan → a validated, actionless timeline surface, or undefined (ignored whole). */
export function planSurface(raw: unknown): ComposedSurface | undefined {
  const parsed = PlanSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const { title, goal, steps } = parsed.data;
  const surface = ComposedSurfaceSchema.safeParse({
    version: 1,
    label: "خطة مقترحة",
    size: "MEDIUM",
    tone: "NEUTRAL",
    testId: "plan-card",
    sections: [
      { type: "header", title, ...(goal ? { subtitle: goal } : {}), badge: { label: "خطة مقترحة", tone: "INFO" }, icon: "SPARKLE" },
      { type: "timeline", label: "الخطوات", steps: steps.map((step) => ({ label: step.title, state: "PENDING", ...(step.detail ? { detail: step.detail } : {}) })) },
      { type: "notice", tone: "INFO", text: PLAN_NOTICE, testId: "plan-notice" },
    ],
  });
  return surface.success ? surface.data : undefined;
}

export const CalculationSchema = z.object({
  title: z.string().trim().min(1).max(120),
  /** A currency code or a short unit («دينار», «كم»); a label only, never converted. */
  unit: z.string().trim().min(1).max(16).optional(),
  lines: z.array(z.object({
    label: z.string().trim().min(1).max(60),
    amount: z.number().finite().nonnegative().max(1e12),
    quantity: z.number().int().min(1).max(100_000).optional(),
  }).strict()).min(1).max(7),
  /** Share the total equally between N people or months («على 3 أشهر»). */
  divideBy: z.number().int().min(2).max(1_000).optional(),
  divideLabel: z.string().trim().min(1).max(40).optional(),
}).strict();

export const CALCULATION_NOTICE = "حساب تقديري من أرقامك أنت، جمعه جاسم: ليس سعرًا من جاسم ولا فاتورة ولا التزامًا بالدفع.";

const ARABIC_DIGITS: Record<string, string> = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9", "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9", "٫": ".", "٬": "," };

/** The numbers the user actually wrote, Arabic-Indic digits and thousands separators included. */
export function numbersInText(text: string): number[] {
  const western = text.replace(/[٠-٩۰-۹٫٬]/gu, (char) => ARABIC_DIGITS[char] ?? char);
  return [...western.matchAll(/\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g)].map((match) => Number(match[0].replace(/,/g, ""))).filter(Number.isFinite);
}

const roundTo = (value: number, digits = 3) => Math.round(value * 10 ** digits) / 10 ** digits;
const formatNumber = (value: number) => roundTo(value).toLocaleString("en-US", { maximumFractionDigits: 3 });

export type CalculationResult = { surface: ComposedSurface; total: number; perShare?: number };

/**
 * A model calculation → a surface whose total the server computed, or undefined when any amount,
 * quantity or divisor is not a number the user wrote in `userText` (the card never invents one).
 */
export function calculationSurface(raw: unknown, userText: string): CalculationResult | undefined {
  const parsed = CalculationSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const { title, unit, lines, divideBy, divideLabel } = parsed.data;
  const written = numbersInText(userText);
  const wrote = (value: number) => written.some((number) => Math.abs(number - value) < 1e-9);
  if (!lines.every((line) => wrote(line.amount) && (line.quantity === undefined || line.quantity === 1 || wrote(line.quantity)))) return undefined;
  if (divideBy !== undefined && !wrote(divideBy)) return undefined;
  const suffix = unit ? ` ${unit}` : "";
  const total = roundTo(lines.reduce((sum, line) => sum + line.amount * (line.quantity ?? 1), 0));
  const perShare = divideBy ? roundTo(total / divideBy) : undefined;
  const surface = ComposedSurfaceSchema.safeParse({
    version: 1,
    label: "حساب تقديري",
    size: "MEDIUM",
    tone: "NEUTRAL",
    testId: "calculation-card",
    sections: [
      { type: "header", title, badge: { label: "حساب تقديري", tone: "INFO" }, icon: "SPARKLE" },
      {
        type: "money",
        lines: [
          ...lines.map((line, index) => ({
            label: line.quantity && line.quantity > 1 ? `${line.label} × ${line.quantity}` : line.label,
            value: `${formatNumber(line.amount * (line.quantity ?? 1))}${suffix}`,
            testId: `calculation-line-${index + 1}`,
            // The user's own figure, unless JassimAI multiplied it by a quantity.
            source: line.quantity && line.quantity > 1 ? "DINAR_DERIVED" : "USER_DECLARED",
          })),
          ...(perShare !== undefined ? [{ label: `${divideLabel ?? "لكل حصة"} (÷ ${divideBy})`, value: `${formatNumber(perShare)}${suffix}`, emphasis: "STRONG", testId: "calculation-share", source: "DINAR_DERIVED" }] : []),
        ],
        total: { label: "المجموع", value: `${formatNumber(total)}${suffix}`, verified: false, testId: "calculation-total", source: "DINAR_DERIVED" },
        disclosure: CALCULATION_NOTICE,
      },
    ],
  });
  return surface.success ? { surface: surface.data, total, ...(perShare !== undefined ? { perShare } : {}) } : undefined;
}
