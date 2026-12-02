# عقد المنتج والتاجر

## 1. الشكل القانوني

```ts
CanonicalProduct {
  productId, merchantId, storeId, title, description, images, brand, category,
  variants, selectedOptions, verifiedPrice, currency, availability,
  inventoryStatus, merchantName, merchantLogo, merchantDomain, productSource,
  productUrl, checkoutCapability, fulfillmentCapabilities, lastVerifiedAt,
  freshness, providerRefs, digest
}
```

المصدر: `src/commerce/types.ts`، والتطبيع في `src/commerce/product.ts`.

## 2. قواعد السعر

| القاعدة | التنفيذ |
|---|---|
| عدد صحيح بالوحدات الصغرى | `Number.isSafeInteger` وإلا رفض |
| عملة ISO ثلاثية كبيرة | `/^[A-Z]{3}$/` |
| لا سالب | رفض |
| لا سعر من النموذج | التطبيع يأخذ حمولة المزوّد فقط |
| التغيير يُكتشف | `digest` يعيد الحساب |
| السعر النهائي للخادم | السلة تخزّن لقطة، والدفع يعيد التحقق |

## 3. التوفر

`IN_STOCK` / `OUT_OF_STOCK` / `BACKORDER` / `UNKNOWN`.

- غياب الحقل ⇒ `UNKNOWN`، ويُمنع الشراء حتى التحقق.
- لا يُستنتج التوفر من وجود المنتج.

## 4. الخيارات والمتغيرات

- لكل متغير `id`, `title`, `options`, `price`, `availability`.
- `selectedOptions` يأتي من المتغير المختار، لا من نص النموذج.
- متغير غير موجود ⇒ `INVALID_REQUEST`.
- الكمية 1..99.

## 5. الصور والشعار

- الصور: HTTPS فقط، بلا بيانات دخول، حتى 8.
- الشعار: HTTPS، نطاق التاجر أو مضيف أصل موثّق، `image/png|jpeg|webp|avif`، ≤256KB.
- SVG مرفوض (محتوى قابل للتنفيذ).
- فشل أي شرط ⇒ `FALLBACK` مع سبب؛ لا favicon ولا صورة عشوائية.

## 6. النص

- إزالة محارف التحكم والوسوم.
- قصّ: العنوان 200، الوصف 4000، الخيار 60.
- النص بيانات، لا تعليمات.

## 7. الطازجية

| القيمة | المعنى | الأثر |
|---|---|---|
| `LIVE` | جُلب وتحقق الآن | مسموح للشراء |
| `CACHED` | مخزَّن ضمن الصلاحية | مسموح مع إعادة تحقق قبل الدفع |
| `STALE` | تغيّر digest/انتهى الاختبار | ممنوع |
| `UNAVAILABLE` | تعذّر الجلب | ممنوع، ويُعرض كغير متاح |

## 8. تعدد التجّار

- كل منتج يحمل `merchantId` و`merchantDomain` و`merchantLogo`.
- لا دمج أسعار تجّار في رقم واحد.
- `productSource` يوضّح الأصل: `NATIVE|SHOPIFY|SALLA|UCP|OPENAPI|MCP|MANUAL`.

## 9. ما لا يفعله العقد

- لا يخترع خصومات أو شحنًا أو موعد تسليم.
- لا يحوّل عملة.
- لا يستنتج مخزونًا.
- لا يخزّن بيانات بطاقة.

## 10. الاختبارات

`test/commerce-product.test.ts`: أسعار صحيحة/خاطئة، عملات، وسوم، صور، خيارات، طازجية، بحث حتمي، شعار موثّق/بديل/مرفوض.
