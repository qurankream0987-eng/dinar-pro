# Product options — visual evidence

Captured from real Chromium runs of `artifacts/api-server/test/product-options-browser-journey.test.ts`
with `OPT_SHOTS` pointing here. Synthetic data only (a test listing and a test buyer).

| File | What it shows |
| --- | --- |
| `options-390-rtl.card.png` / `.page.png` | the options card on a phone, native RTL |
| `options-390-ltr.*` | the same page with document direction forced to LTR (not a product locale) |
| `options-1440-rtl.*` | the options card on a desktop, RTL |
| `cart-390-rtl.page.png`, `cart-1440-rtl.page.png` | the cart line with its chosen options |

`options-1440-ltr.*` is deliberately absent: the run that produced LTR evidence reached 390 and then
stopped, and later attempts failed on the browser environment (`net::ERR_INSUFFICIENT_RESOURCES`).
An earlier "LTR" capture was byte-identical to RTL — `html { direction: rtl }` beats the `dir`
attribute — so it was discarded rather than kept as false evidence.

Findings from these images: `docs/process/PRODUCT-OPTIONS-VISUAL-REVIEW-AR.md`.
