# هوية التاجر ومصدر البيانات

## 1. لماذا

بطاقة تحمل شعارًا خاطئًا أسوأ من بطاقة بلا شعار: تُنسب منتجًا إلى جهة لم توافق. لذلك الشعار **أصل مُتحقَّق** لا استنتاج.

## 2. قواعد الشعار

| الشرط | السلوك |
|---|---|
| HTTPS | غير ذلك ⇒ بديل |
| نطاق التاجر أو مضيف أصل موثّق | غير ذلك ⇒ بديل |
| `image/png`, `image/jpeg`, `image/webp`, `image/avif` | غير ذلك ⇒ بديل |
| ≤256KB | غير ذلك ⇒ بديل |
| بلا بيانات دخول في الرابط | غير ذلك ⇒ بديل |
| 2xx | غير ذلك ⇒ بديل |

SVG مرفوض صراحةً: ملف SVG يمكن أن يحمل سكربتًا.

عند الفشل: `{ url:null, verified:false, kind:"FALLBACK", reason }`، وتُعرض أحرف أولى من الاسم.

## 3. التحقق من الملكية

| الوسيلة | `verificationMethod` | متى |
|---|---|---|
| DNS TXT | `DNS_TXT` | سجل يثبت الملكية |
| ملف well-known | `WELL_KNOWN` | `/.well-known/jassim-merchant` |
| كتالوج موقّع | `SIGNED_CATALOG` | توقيع مفتاح معلن |
| لا شيء | `NONE` | مجرد وصول للموقع |

`verified:true` فقط عند وسيلة مسمّاة و`proof:true`. مجرد أن الموقع يعمل ليس ملكية.

## 4. المصدر (provenance)

| الحقل | المعنى |
|---|---|
| `productSource` | NATIVE/SHOPIFY/SALLA/UCP/OPENAPI/MCP/MANUAL |
| `providerRefs.productId` | معرّف المزوّد الأصلي |
| `providerRefs.url` | رابط المنتج |
| `merchantDomain` | نطاق التاجر |
| `freshness` | LIVE/CACHED/STALE/UNAVAILABLE |
| `lastVerifiedAt` | آخر تحقق |
| `digest` | بصمة اللقطة |

## 5. العرض

- اسم التاجر + النطاق دائمًا.
- الشعار صغير، لا يطغى على صورة المنتج.
- شارة «موثّق» فقط عند `verified`.
- عند البديل: لا صورة، أحرف أولى، ولا ادعاء.
- الصورة الرئيسية من صور التاجر فقط.

## 6. ما يُرفض

- favicon كشعار.
- شعار من نتائج بحث.
- صورة مولّدة بالذكاء الاصطناعي تُنسب لتاجر.
- شعار من نطاق آخر بلا إثبات.
- شعار Base64 داخل الاستجابة.

## 7. الاختبارات

`test/commerce-product.test.ts` (نطاق، HTTPS، SVG، حجم، نطاق أجنبي)، `test/commerce-security.test.ts` (loopback لا يُجلب)، `test/commerce-cards.test.ts` (بديل محايد).
