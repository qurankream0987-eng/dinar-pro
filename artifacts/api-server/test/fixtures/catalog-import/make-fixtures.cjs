/**
 * Regenerates the catalog-import PDF fixtures (run once, the PDFs are committed):
 *   node make-fixtures.cjs   (needs playwright + chromium; python3 reportlab for the encrypted one)
 * Real PDFs as merchants send them: Chromium shapes Arabic (presentation forms, lam-alef
 * ligatures) and embeds real raster images, exactly like "print to PDF" from a browser or Word.
 */
const { chromium } = require("playwright");
const { PNG } = require("pngjs");
const { execFileSync } = require("node:child_process");
const swatch = (r, g, b) => {
  const png = new PNG({ width: 64, height: 48 });
  for (let i = 0; i < png.data.length; i += 4) { png.data[i] = r; png.data[i + 1] = g; png.data[i + 2] = b; png.data[i + 3] = 255; }
  for (let y = 10; y < 38; y++) for (let x = 16; x < 48; x++) { const i = (y * 64 + x) * 4; png.data[i] = 255 - r; png.data[i + 1] = 255 - g; png.data[i + 2] = 255 - b; }
  return "data:image/png;base64," + PNG.sync.write(png).toString("base64");
};
const css = `body{font-family:'DejaVu Sans';font-size:13px;margin:32px} h1{font-size:26px} h2{font-size:19px;margin-top:22px} p{margin:4px 0} .row{display:flex;align-items:center;gap:12px;margin:10px 0} .row img{width:72px;height:54px} .brk{page-break-before:always}`;
const docs = {
  "ar-menu.pdf": `<html dir="rtl"><body><h1>مطعم الاختبار</h1>
<h2>البرغر</h2>
<div class="row"><img src="${swatch(200, 70, 30)}"><div><p>برغر كلاسيك ........ 2.500 د.أ</p><p>لحم بقري مشوي مع خس وطماطم</p></div></div>
<p>+ جبنة إضافية 0.350 د.أ</p><p>+ بيكون 0.500 د.أ</p>
<p>برغر دجاج: صغير 1.750 د.أ | كبير 2.750 د.أ</p>
<p>برغر نباتي ........ السعر عند الطلب</p>
<h2>المشروبات</h2>
<p>عصير برتقال 250 مل ........ 1.250 د.أ</p>
<p>قهوة عربية ........ 1.000 دينار</p>
<h2 class="brk">الحلويات</h2>
<p>كنافة نابلسية ........ 3.000 د.أ</p><p>بالجبنة النابلسية والقطر</p>
<p>كيك الشوكولاتة ........ 2.000 / 2.500 د.أ</p>
<p>برغر كلاسيك ........ 2.500 د.أ</p>
</body></html>`,
  "en-catalog.pdf": `<html dir="ltr"><body><h1>Accessories Catalog</h1><p>All prices in USD</p>
<h2>Phone Accessories</h2>
<div class="row"><img src="${swatch(30, 90, 200)}"><div><p>Silicone Case ........ 12.99</p><p>Soft-touch silicone, fits most phones</p></div></div>
<p>Colors: Black, Blue, Red</p>
<p>Charger 20W ........ $19.50</p>
<p>USB Cable 1m ........ 7.00</p>
<h2>Clothing</h2>
<p>Logo T-Shirt ........ 15.00</p><p>Sizes: S, M, L, XL</p>
<p>Leather Wallet ........ 1,250</p>
<p>Mystery Box ........</p>
</body></html>`,
  "mixed.pdf": `<html dir="rtl"><body><h1>متجر الإلكترونيات Electronics Store</h1>
<h2>هواتف Phones</h2>
<p>Samsung Galaxy A54 سامسونج ........ 289 JOD</p><p>السعة: 128GB، 256GB</p>
<p>Apple AirPods ........ $199</p>
<h2 class="brk">إكسسوارات Accessories</h2>
<p>شاحن سريع Fast Charger ........ 9.500 د.أ</p>
<h2 class="brk">أثاث Furniture</h2>
<p>كنبة ثلاثية Sofa 3-seater ........ 450 د.أ</p><p>الخامة: قماش، جلد</p>
<p>طاولة قهوة Coffee Table ........ 85 د.أ</p>
</body></html>`,
  "images.pdf": `<html dir="rtl"><body><h1>كتالوج الصور</h1>
<div class="row"><img src="${swatch(220, 40, 40)}"><p>حقيبة يد حمراء ........ 25 د.أ</p></div>
<div class="row"><img src="${swatch(40, 160, 60)}"><p>محفظة خضراء ........ 12 د.أ</p></div>
<div class="row"><img src="${swatch(240, 200, 30)}"><p>قبعة صفراء ........ 8 د.أ</p></div>
</body></html>`,
  "scanned.pdf": `<html><body><img src="${swatch(120, 120, 120)}" style="width:500px;height:700px"></body></html>`,
};
(async () => {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const [name, html] of Object.entries(docs)) {
    await page.setContent(`<style>${css}</style>${html}`);
    await page.pdf({ path: `${__dirname}/${name}`, format: "A4" });
  }
  await browser.close();
  execFileSync("python3", ["-c", `
from reportlab.pdfgen import canvas
from reportlab.lib import pdfencrypt
c = canvas.Canvas("${__dirname}/encrypted.pdf", encrypt=pdfencrypt.StandardEncryption("secret-user", "secret-owner", canPrint=0))
c.drawString(72, 720, "Locked Product ........ 10.00 USD")
c.save()`]);
})();
