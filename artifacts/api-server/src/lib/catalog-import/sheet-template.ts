/**
 * The ready price-list file (DINAR_SHEET_TEMPLATE): an Excel workbook whose headings are the ones
 * sheet-products.ts reads. The first sheet is empty but for its headings; how to fill it is written on the
 * second, which has no heading row and so is never read as products.
 */
import { crc32 } from "node:zlib";
import { sheetPhotosEnabled } from "./flag";

export const TEMPLATE_PATH = "/api/catalog-imports/template";

/** heading, width, text column: a barcode must stay text, or Excel turns it into 6.25E+12. */
export const templateColumns = (currency: string): [string, number, boolean][] => [
  ["باركود", 18, true],
  ["اسم الصنف", 34, false],
  ["الوصف", 40, false],
  ["الوحدة", 12, false],
  [`السعر (${currency})`, 14, false],
  ["سعر الجملة", 14, false],
  ["كمية الجملة", 14, false],
  ["الحد الأدنى للطلب", 18, false],
  ["المخزون", 12, false],
  ["رمز الصنف", 16, true],
  ...(sheetPhotosEnabled() ? [["رابط الصورة", 40, true] as [string, number, boolean]] : []),
];
const help = () => [
  "املأ الورقة الأولى: كل صف منتج واحد، ولا تغيّر أسماء الأعمدة.",
  "اسم الصنف والسعر مطلوبان، والباقي اختياري.",
  "الباركود يمنع التكرار، ويجعل تحديث السعر أو الكمية لاحقًا بملف صغير.",
  "سعر الجملة يحتاج كمية الجملة، مثل: السعر 3.000، سعر الجملة 2.700، كمية الجملة 10.",
  "المخزون 0 يعني أن المنتج نفد.",
  "مثال لصف: 6250000000011، مياه تجريبية 12×1.5 لتر، كرتونة مياه، كرتونة، 3.000، 2.700، 10، 5، 200",
  ...(sheetPhotosEnabled() ? ["الصورة مطلوبة للنشر: ضع رابطها المباشر في «رابط الصورة»، أو أرسل ملف ZIP فيه صور اسم كل منها باركود المنتج، أو صوّر المنتجات بهاتفك."] : []),
  "بعد التعبئة احفظ الملف وأرسله لجاسم في المحادثة. لن يُنشر شيء قبل موافقتك.",
];

const xml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const cell = (ref: string, text: string, style: number) => `<c r="${ref}" t="inlineStr" s="${style}"><is><t>${xml(text)}</t></is></c>`;
const NS = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

/** Files stored as they are (no compression), which every spreadsheet program opens. */
function zip(parts: [string, string][]): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of parts) {
    const data = Buffer.from(text, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x21, 12); // 1980-01-01: the same file every time
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    local.copy(entry, 6, 4, 28);
    entry.writeUInt32LE(offset, 42);
    locals.push(local, Buffer.from(name), data);
    central.push(entry, Buffer.from(name));
    offset += 30 + name.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

export function sheetTemplate(currency: string): Buffer {
  const columns = templateColumns(currency);
  const cols = columns.map(([, width, text], index) => `<col min="${index + 1}" max="${index + 1}" width="${width}" customWidth="1"${text ? ' style="2"' : ""}/>`).join("");
  const headings = columns.map(([heading], index) => cell(`${String.fromCharCode(65 + index)}1`, heading, 1)).join("");
  const lines = help().map((line, index) => `<row r="${index + 1}">${cell(`A${index + 1}`, line, 0)}</row>`).join("");
  return zip([
    ["[Content_Types].xml", `${HEAD}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`],
    ["_rels/.rels", `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `${HEAD}<workbook ${NS} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="المنتجات" sheetId="1" r:id="rId1"/><sheet name="طريقة التعبئة" sheetId="2" r:id="rId2"/></sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `${HEAD}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", `${HEAD}<styleSheet ${NS}><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
    ["xl/worksheets/sheet1.xml", `${HEAD}<worksheet ${NS}><sheetViews><sheetView rightToLeft="1" tabSelected="1" workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData><row r="1">${headings}</row></sheetData></worksheet>`],
    ["xl/worksheets/sheet2.xml", `${HEAD}<worksheet ${NS}><sheetViews><sheetView rightToLeft="1" workbookViewId="0"/></sheetViews><cols><col min="1" max="1" width="110" customWidth="1"/></cols><sheetData>${lines}</sheetData></worksheet>`],
  ]);
}
