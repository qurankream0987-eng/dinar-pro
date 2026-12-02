# مصفوفة الحقيقي مقابل المحاكى

`REAL` = نُفِّذ واختُبر بطرفية حقيقية (خادم محلي أو محرك فعلي). `SIMULATED` = العقد مُختبر بطرفية وهمية. `CONTRACT` = تحويل بيانات فقط، بلا شبكة. `BLOCKED` = يحتاج المالك. `NOT IMPLEMENTED` = غير موجود.

## 1. الاكتشاف والتنفيذ

| القدرة | الحالة | الدليل |
|---|---|---|
| OpenAPI 3 JSON | REAL | `discovery.test.ts` |
| OpenAPI YAML | NOT IMPLEMENTED | رفض صريح |
| MCP initialize/tools/list/call | REAL | `mcp.test.ts` |
| MCP SSE نقل كامل | NOT IMPLEMENTED | يُقرأ إطار فقط |
| A2A بطاقة + message/send + tasks/get | REAL | `universal.test.ts` |
| A2A tasks/cancel | REAL | `universal.test.ts` |
| A2A streaming/push | NOT IMPLEMENTED | — |
| UCP profile + نقل مُعلَن | REAL | `universal.test.ts` |
| UCP checkout حقيقي | SIMULATED | محوّل + fixture |
| OAuth metadata + PKCE + CIMD + DCR | REAL | `oauth*.test.ts` |
| إبطال لدى مزوّد حقيقي | BLOCKED | لا مزوّد |
| WebMCP | SIMULATED | جسر وهمي |
| WebMCP على Chrome 155+ | BLOCKED | لا متصفح |
| متصفح قراءة | SIMULATED | جسر وهمي |
| متصفح كتابة/شراء | NOT IMPLEMENTED | مرفوض |
| GraphQL / Webhooks | NOT IMPLEMENTED | — |

## 2. التجارة

| القدرة | الحالة | ملاحظة |
|---|---|---|
| كتالوج قانوني 33 قدرة | REAL | `commerce-catalog.test.ts` |
| تطبيع منتج وسعر وتوفر | REAL | `commerce-product.test.ts` |
| شعار موثّق/بديل | REAL | نفس الملف |
| بحث منتجات | REAL | محرك فعلي |
| سلة متعددة التجّار | REAL | `commerce-cart.test.ts` |
| إعادة تحقق | REAL | نفس الملف |
| إبطال تكرار الإضافة | REAL | نفس الملف |
| بطاقات conversation (5 أنواع) | REAL (عقد) | `commerce-cards.test.ts` |
| عرض البطاقة بصريًا | NOT TESTED | مسؤولية Google |
| جلسة دفع + حالات | REAL | `commerce-checkout.test.ts` |
| مراجعة حتمية | REAL | نفس الملف |
| تحقق رابط التسليم | REAL | نفس الملف |
| طلب مؤكَّد موثّق | REAL | نفس الملف |
| منع الطلب المزدوج | REAL | نفس الملف |
| متجر أصلي (Native) | REAL | محرك فعلي |
| Shopify Storefront mapping | CONTRACT/SIMULATED | لا اتصال |
| Shopify cart/checkoutUrl حقيقي | BLOCKED | Storefront API + اعتماد |
| Salla كتالوج/طلبات | CONTRACT/SIMULATED | لا اتصال |
| Salla checkout | NOT IMPLEMENTED | لا تُدَّعى |
| UCP checkout | SIMULATED | fixture |
| تتبّع شحنة حقيقي | NOT IMPLEMENTED | لا مزوّد |
| تحديث طلب عبر webhook | NOT IMPLEMENTED | — |

## 3. الأمان

| البند | الحالة |
|---|---|
| SSRF/rebinding/redirect/حجم/مهلة | REAL |
| عزل مستأجرين | REAL |
| scope escalation | REAL |
| رفض بطاقة | REAL |
| توقيع webhook | لا سطح |

## 4. الدفع

| البند | الحالة |
|---|---|
| تنفيذ دفع | **DISABLED بقرار المالك** |
| حفظ بطاقة | مرفوض |
| محفظة/تسوية/اشتراك | NOT IMPLEMENTED |
| تسليم لصفحة التاجر | REAL (بتحقق نطاق) |

## 5. قاعدة القراءة

لا يُنقل بند من `SIMULATED` إلى `REAL` إلا باختبار جديد يلامس طرفًا حقيقيًا. ولا يُنقل إلى `REAL` لأنه «يعمل في الوهمي».
