# Catalog PDF fixtures

Synthetic price lists used by `test/catalog-*.test.ts`. They hold no real merchant data: the
product names, prices and option differences are invented for testing.

| File | What it is | How it was produced |
| --- | --- | --- |
| `ar-price-list.pdf` | Arabic digital PDF (real text layer, RTL) | Chrome `--print-to-pdf` of `source/ar-price-list.html` |
| `en-price-list.pdf` | English digital PDF (real text layer, LTR) | Chrome `--print-to-pdf` of `source/en-price-list.html` |
| `ar-scanned.pdf` | Arabic **image-only** PDF (no text layer at all) | Chrome screenshot of `source/ar-price-list.html` at device scale factor 2, embedded in a one-page A4 PDF with `pdf-lib` |

The Arabic digital fixture is deliberately a *hard* case: Chrome's PDF writer emits Arabic as one
presentation-form glyph per text item, laid out visually, so a naive extractor returns reversed
`U+FExx` glyphs. `src/catalog/text-layout.ts` is what turns that back into logical Arabic.

## Regenerating

```bash
CHROME="/c/Program Files (x86)/Google/Chrome/Application/chrome.exe"
cd artifacts/api-server/test/fixtures/catalog

"$CHROME" --headless=new --disable-gpu --no-pdf-header-footer \
  --print-to-pdf=ar-price-list.pdf "file://$(cygpath -m "$PWD/source/ar-price-list.html")"
"$CHROME" --headless=new --disable-gpu --no-pdf-header-footer \
  --print-to-pdf=en-price-list.pdf "file://$(cygpath -m "$PWD/source/en-price-list.html")"

# Image-only "scan": screenshot → one-page PDF
"$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 \
  --window-size=760,560 --screenshot=/tmp/ar-page.png "file://$(cygpath -m "$PWD/source/ar-price-list.html")"
bun -e '
import { readFile, writeFile } from "node:fs/promises";
import { PDFDocument } from "pdf-lib";
const image = await (await PDFDocument.create()).embedPng(await readFile("/tmp/ar-page.png"));
const pdf = await PDFDocument.create();
const embedded = await pdf.embedPng(await readFile("/tmp/ar-page.png"));
const page = pdf.addPage([595, 842]);
const scale = Math.min(555 / embedded.width, 800 / embedded.height);
page.drawImage(embedded, { x: 20, y: 822 - embedded.height * scale, width: embedded.width * scale, height: embedded.height * scale });
await writeFile("ar-scanned.pdf", await pdf.save());
'
```

(`pdf-lib` is only needed for the scan fixture; it is not a runtime dependency.)

## What the fixtures are expected to contain

Both digital lists declare `JOD` and a four-row table; the fourth row (`سلطة سيزر` / `Caesar
Salad`) has an empty price cell on purpose, and the last option line (`عرض -0.250` / `Promo -0.250`)
carries a negative difference the options engine forbids. The tests assert exactly that: the missing
price stays missing (with an issue), and the negative difference is refused instead of being
imported.

The scan has the same page as an image only — no text layer — so it exercises the OCR path.
