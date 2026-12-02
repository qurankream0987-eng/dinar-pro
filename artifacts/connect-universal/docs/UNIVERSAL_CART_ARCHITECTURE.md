# معمارية السلة الموحّدة

## 1. سلة للمستخدم، سلات فرعية للتجّار

```
Cart (user-facing)
 ├── SubCart(merchant A, SAR)
 │     ├── item → snapshot(product, variant, price, digest)
 │     └── subtotal
 ├── SubCart(merchant B, USD)
 │     ├── item
 │     └── subtotal
 ├── combinedSubtotal: null عند اختلاف العملة أو وجود مانع
 └── multiMerchant / multiCurrency
```

لا يوجد «دفع واحد» يخلط تجّارًا. الدفع يتفرّع إلى جلسات منفصلة لكل تاجر.

## 2. البيانات

`commerce_carts` (tenant, user)، `commerce_cart_items` (merchant, product, variant, quantity, unit_amount, currency, snapshot_json)، مع `UNIQUE(cart_id, merchant_id, product_id, variant_id)`.

## 3. القواعد

| القاعدة | التنفيذ |
|---|---|
| الخادم سلطة السعر | يُقرأ المنتج المخزَّن ويُحسب من متغيّره |
| لا سعر من العميل | لا حقل سعر في أي مسار |
| لقطة ثابتة | `snapshot_json` يحفظ ما رآه المستخدم |
| إعادة تحقق قبل الدفع | `revalidate` يعيد القراءة من المزوّد |
| فصل العملات | إجمالي لكل تاجر، والموحّد فقط عند تطابق العملة |
| فصل التجّار | مفتاح التجميع `merchant_id` |
| الكمية | 1..99، ورفض غير الصحيح |
| التكرار | `Idempotency-Key` على الإضافة |
| العزل | كل استعلام بـ`tenant_id` |

## 4. دورة حياة العنصر

```
إضافة → لقطة (LIVE) → تعديل كمية → إعادة تحقق
                              ├── سعر تغيّر → استبدال اللقطة بالسعر الجديد
                              ├── منتج اختفى → UNAVAILABLE
                              └── خيار اختفى → STALE
حذف → حذف الصف فقط؛ لا يمس الطلبات
```

## 5. الموانع (blockers)

تظهر لكل سلة فرعية، وتمنع الدفع:

- منتج غير متوفر.
- سعر غير مُتحقَّق.
- عملات مختلطة داخل تاجر.
- تاجر لا يعلن قدرة دفع.
- تاجر غير مسجل في المستأجر.

## 6. ما لا تفعله

- لا تحجز مخزونًا (لا API حجز موثّق).
- لا تدمج عملات.
- لا تُنشئ طلبًا.
- لا تحتفظ ببيانات بطاقة.
- لا تعتمد على حالة الواجهة.

## 7. واجهة HTTP

| المسار | الوظيفة |
|---|---|
| `GET /api/v1/commerce/cart` | السلة مجمّعة |
| `POST /api/v1/commerce/cart/items` | إضافة (مع `Idempotency-Key`) |
| `PATCH /api/v1/commerce/cart/items/:id` | كمية |
| `DELETE /api/v1/commerce/cart/items/:id` | حذف |
| `POST /api/v1/commerce/cart/revalidate` | إعادة تحقق |

## 8. الاختبارات

`test/commerce-cart.test.ts`: تعدد التجّار، عملتان، إجمالي موحّد، حدود الكمية، العزل، التكرار، الرفض، إعادة التحقق، مانع غياب الدفع.
