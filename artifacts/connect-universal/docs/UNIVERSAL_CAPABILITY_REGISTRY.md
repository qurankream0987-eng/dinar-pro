# سجل القدرات القانوني

## 1. المشكلة التي يحلّها

بدون لغة مشتركة، كل تاجر يسمّي أشياءه بنفسه، فيصبح كل تكامل حالة خاصة. الكتالوج القانوني يجعل «إضافة منتج» قدرة واحدة `product.create` يتحقق منها المحرك نفسه أيًّا كان المزوّد.

## 2. العائلات

**COMMERCE (23):** `product.search/read/create/update/delete`, `inventory.read/update`, `price.read/update`, `cart.create/read/update`, `checkout.prepare/read/redirect/complete`, `order.create/read/update/cancel`, `shipment.read/track`, `customer.read`.

**GENERAL (10):** `files.read/write`, `calendar.read/write`, `messages.read/send`, `documents.read/create`, `workflow.execute`, `reports.read`.

المصدر: `src/commerce/types.ts` و`src/commerce/catalog.ts`.

## 3. كل تعريف يحمل

| الحقل | المعنى |
|---|---|
| `kind` | READ / WRITE / EXECUTE |
| `risk` | LOW → CRITICAL |
| `requiresConfirmation` | كل غير القراءة = true |
| `idempotency` | KEYED لغير القراءة، NONE للقراءة |
| `scopes` | أسماء محايدة تُترجم في المحوّل |
| `financial` | `checkout.complete` فقط |

## 4. قواعد التصريح

1. التاجر يعلن **IDs** فقط من الكتالوج؛ معرّف غير معروف ⇒ رفض كامل للـmanifest.
2. التصريح لا يتوسّع: `checkout.complete` لا يعني `checkout.prepare`.
3. `scopeEscalation()` يكشف محاولة طلب scope لم تصرّح به القدرات.
4. قدرة غير مصرّح بها تبقى غير متاحة، ويُشرح السبب في البطاقة.
5. بلا صفحة دفع حقيقية، تُسقط قدرات `checkout.*` من التصريح (لا زر بلا وجهة).

## 5. من الاكتشاف إلى القدرة

| البروتوكول | التحويل |
|---|---|
| OpenAPI | عملية → `key`، method يحدد kind، schema → inputSchema |
| MCP | tool → قدرة، `readOnlyHint` يخفض التصنيف فقط عند اسم قرائي (WebMCP) |
| A2A | skill → قدرة تنفيذ، النتيجة `EXECUTED_UNCONFIRMED` |
| UCP | نقل مُعلَن → قدرة REST؛ بلا نقل = لا أداة |
| متصفح | خطوة قراءة → READ؛ أي غموض → EXECUTE |

## 6. حالة القدرة

```
UNVERIFIED → HEALTHY → DEGRADED → STALE
      ↘ EXPIRED / REVOKED (نهائية حتى إعادة الربط)
```

- `HEALTHY`: منح + اختبار ناجح ≤24 ساعة + اتصال سليم + OAuth صالح.
- `DEGRADED`: قراءة فقط.
- `STALE`: يحجب القراءة والتنفيذ حتى إعادة الاكتشاف.
- الحالة **تُشتق** عند القراءة من `grant + verification + age + connection + oauth`.

## 7. التخزين

`capabilities` مع `protocol` و`meta_json`، و`UNIQUE(connection_id, key)`. البحث مفهرس، مرتّب حتميًا، وcursor يحمل إصدار السجل.

## 8. الاختبارات

`test/registry.test.ts` (كل انتقال وحجب STALE)، `test/commerce-catalog.test.ts` (الكتالوج، التصريح، تصعيد scope)، `test/runtime.test.ts` (بحث/تحميل/ميزانية).
