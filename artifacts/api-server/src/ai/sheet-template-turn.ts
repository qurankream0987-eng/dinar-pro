/**
 * «أعطني قالب Excel للمنتجات», «بدي ملف جاهز للأسعار» typed or spoken: the ready file to fill in, as a card
 * with a download button (DINAR_SHEET_TEMPLATE). Read and answered in code, no model call.
 */
import { randomUUID } from "node:crypto";
import { ProductControlPayload } from "@workspace/api-zod/conversation-runtime";
import { sheetTemplateEnabled, sheetUpdateEnabled } from "../lib/catalog-import/flag";
import { TEMPLATE_PATH } from "../lib/catalog-import/sheet-template";
import type { ToolResult } from "./tool-registry";

const SHEET = "(?:excel|اكسل|اكسيل|ايكسل|الاكسل|الاكسيل)";
const TEMPLATE = "(?:قالب|القالب|نموذج|النموذج|template)";
const ASK = [
  new RegExp(`${TEMPLATE}.*(?:${SHEET}|منتجات|المنتجات|اسعار|الاسعار|بضاعه|البضاعه)`, "u"),
  new RegExp(`(?:ملف|ملفا|شيت)\\s+(?:${SHEET}\\s+)?(?:جاهز|فارغ|فاضي)`, "u"),
  new RegExp(`${SHEET}\\s+(?:جاهز|فارغ|فاضي)`, "u"),
];

/** Pure: does this sentence ask for the ready file? `text` is already normalised (normalizeControlText). */
export const asksForTemplate = (text: string) => text.length <= 90 && ASK.some((pattern) => pattern.test(text.toLowerCase()));

export function executeSheetTemplateTurn(text: string): { tool: string; version: number; result: ToolResult } | null {
  if (!sheetTemplateEnabled() || !asksForTemplate(text)) return null;
  const title = "ملف Excel جاهز لمنتجاتك";
  const lines = [
    "نزّله، واملأ صفًا لكل منتج، ثم أرسله هنا. الاسم والسعر مطلوبان، والباقي اختياري.",
    "اكتب الباركود إن وجد: يمنع التكرار.",
    ...(sheetUpdateEnabled() ? ["ولتغيير الأسعار أو الكميات لاحقًا، أرسل ملفًا فيه الباركود والسعر أو المخزون فقط."] : []),
  ];
  const control = ProductControlPayload.parse({ view: "CONTROL_NOTICE", tone: "INFO", title, lines, download: { href: TEMPLATE_PATH, label: "نزّل القالب" } });
  return { tool: "productControl", version: 1, result: { kind: "SURFACE", surface: "CONTROL_NOTICE", resultSetId: randomUUID(), prompt: [title, ...lines].join(" "), query: {}, listings: [], control } as unknown as ToolResult };
}
