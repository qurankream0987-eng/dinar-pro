# عقد تنسيق الدفع

## 1. ما هو وما ليس

**هو**: آلة حالات تنسّق اختيار المنتجات، التحقق من الأسعار، بيانات المشتري، المراجعة، والتسليم لصفحة التاجر.

**ليس**: معالج دفع. لا بطاقة، لا محفظة، لا تسوية، لا استدعاء مزوّد دفع. تنفيذ الدفع **معطّل بقرار المالك**.

## 2. الحالات

| الحالة | المعنى | الانتقالات المسموحة |
|---|---|---|
| `DRAFT` | أُنشئت | VALIDATING, CANCELLED, EXPIRED |
| `VALIDATING` | تحقق أسعار/مخزون | READY_FOR_REVIEW, REQUIRES_BUYER_INPUT, FAILED, EXPIRED |
| `READY_FOR_REVIEW` | جاهزة للمراجعة | PENDING_CONFIRMATION, REQUIRES_MERCHANT_HANDOFF, REQUIRES_BUYER_INPUT, CANCELLED, EXPIRED |
| `REQUIRES_BUYER_INPUT` | بيانات ناقصة | READY_FOR_REVIEW, VALIDATING, CANCELLED, EXPIRED |
| `PENDING_CONFIRMATION` | بانتظار تأكيد صريح | REQUIRES_MERCHANT_HANDOFF, COMPLETED, FAILED, CANCELLED, EXPIRED |
| `REQUIRES_MERCHANT_HANDOFF` | سُلّمت للتاجر | COMPLETED, FAILED, CANCELLED, EXPIRED |
| `COMPLETED` | طلب مؤكَّد موثّق | — |
| `FAILED` | فشل | — |
| `CANCELLED` | ألغيت | — |
| `EXPIRED` | انتهت (30 دقيقة) | — |

أي انتقال غير مذكور ⇒ `INVALID_REQUEST`.

## 3. الدورة

1. `POST /commerce/checkout` → جلسة لكل تاجر قابل للدفع؛ غير القابل يُذكر في `skipped`.
2. `GET .../review` → مراجعة حتمية.
3. `POST .../buyer` → بيانات المشتري (بلا أي حقل بطاقة).
4. `POST .../authorize {confirm:true, handoffUrl?}` → تحقق نطاق، ثم `REQUIRES_MERCHANT_HANDOFF`.
5. المستخدم يكمل على صفحة التاجر.
6. `POST .../complete {providerOrderId, verified:true}` → `COMPLETED` + طلب.

## 4. المراجعة الحتمية

تحتوي: هوية التاجر وشعاره، الأسطر والخيارات، الكميات، أسعار الوحدات، المجموع الفرعي، الشحن/الضريبة **إن قُدِّما فعلًا**، الخصم إن تحقق، الإجمالي، طريقة التسليم، رابط الدفع، وأي حقل ناقص. وتعلن صراحة:

```json
{ "orderCreated": false, "paymentExecution": "DISABLED" }
```

## 5. قواعد الأمان

| القاعدة | السبب |
|---|---|
| `confirm:true` إلزامي | لا شراء صامت من النموذج |
| رابط الدفع HTTPS على نطاق التاجر | منع تحويل لموقع آخر |
| رفض `javascript:`/بيانات دخول | منع الحقن |
| رفض أي حقل بطاقة | حدود الدفع |
| `verified:true` فقط للإكمال | لا تأكيد بلا دليل |
| `UNIQUE(checkout_id)` + إرجاع الطلب القائم | منع الطلب المزدوج |
| 30 دقيقة صلاحية | تقليل الجلسات المعلّقة |

## 6. تعدد التجّار

- جلسة لكل تاجر.
- لا دمج دفع أو طلب.
- الواجهة تُظهر أن الشراء من أكثر من تاجر.
- كل جلسة تحمل شعار واسم تاجرها.

## 7. ما لا يفعله

- لا ينشئ `order` بلا معرّف مزوّد.
- لا يعتبر redirect دليلًا.
- لا يخمّن شحنًا أو ضريبة.
- لا يخزّن بطاقة.
- لا يعيد استخدام جلسة منتهية.

## 8. الاختبارات

`test/commerce-checkout.test.ts`: بيانات ناقصة، مراجعة، تأكيد، نطاق خبيث، إكمال غير موثّق، طلب واحد عند التكرار، انتقال غير مسموح، انتهاء، تعدد التجّار، رفض الدفع.
