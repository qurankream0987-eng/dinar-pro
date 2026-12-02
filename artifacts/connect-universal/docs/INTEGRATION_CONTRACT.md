# عقد التكامل — Jassim Connect Universal HTTP API

هذا هو العقد الذي يستهلكه مضيف مثل JassimAI. كل ما هو خارج هذه القائمة غير مضمون.

## 1. المصادقة والمستأجر

| الترويسة | المعنى |
|---|---|
| `Authorization: Bearer <token>` | توكن المستأجر (أو توكن إدارة عند bootstrap) |
| `X-Actor-Id` | معرّف المستخدم النهائي داخل المستأجر |
| `Idempotency-Key` | إلزامي على التنفيذ |

المستأجر يُشتق من التوكن، **لا** من جسم الطلب أو معرّف يرسله العميل.

## 2. المسارات

### الصحة
`GET /api/v1/health` → `{"ok":true,"service":"jassim-connect"}`

### الاكتشاف
`POST /api/v1/discover` `{ "url": "https://shop.example" }`
→ `DiscoveryReport`: البروتوكولات المكتشفة، القدرات، `ownerActions`، `warnings`.

الاكتشاف لا يمنح شيئًا. النتيجة قابلة للعرض، وكل قدرة `UNVERIFIED`.

### الاتصال والمنح
`POST /api/v1/connections` `{ url, grants: string[], report? }` → اتصال + قدرات.
`PATCH /api/v1/connections/:id/grants` `{ grants }` → سحب/إضافة.
`DELETE /api/v1/connections/:id` → فصل (يحاول الإبطال لدى المزوّد).

### OAuth
`POST /api/v1/connections/:id/oauth/start` → `{ authorizationUrl, state }`
`GET  /api/v1/connections/:id/oauth/status` → `{ authorized, expiresAt }`
`POST /api/v1/connections/:id/refresh` → تجديد
`DELETE /api/v1/connections/:id/oauth` → إبطال لدى المزوّد وحذف التوكن

إن لم يدعم المزوّد CIMD ولا DCR يعيد `registrationRequired` مع `ownerAction`.

### الموافقة
`POST /api/v1/approvals` `{ connectionId, capabilityKey, args }` → `{ approvalId }`
`POST /api/v1/approvals/:id/decision` `{ decision: "APPROVED" | "DENIED" }`

الموافقة مرتبطة ببصمة الوسائط، أحادية الاستخدام، ولها TTL.

### التنفيذ
`POST /api/v1/execute` `{ connectionId, capabilityKey, args, approvalId? }`
→ `ExecutionResult`: `{ status, data, capabilityState, verification, audit }`

`status` ∈ `EXECUTED_VERIFIED` | `EXECUTED_UNCONFIRMED` | `REQUIRES_APPROVAL` | `REQUIRES_AUTH` | `BLOCKED_*`.

### الإلغاء
`POST /api/v1/execute/:id/cancel` → يقطع الاتصال الجاري.
`POST /api/v1/connections/:id/a2a/tasks/:taskId/cancel` → إلغاء مهمة A2A لدى الوكيل.

### سجل القدرات (للوكيل)
`GET  /api/v1/tools/search?q=&limit=&cursor=` → نتائج مضغوطة + `cursor`
`GET  /api/v1/tools/load?key=` → مخطط أداة واحد
`POST /api/v1/tools/invoke` `{ key, args, approvalId? }`
`GET  /api/v1/tools/stats` → أعداد الحالات

## 3. شكل القدرة

```json
{
  "key": "openapi.products.list",
  "protocol": "OPENAPI",
  "title": "List products",
  "summary": "…",
  "state": "HEALTHY",
  "kind": "READ",
  "inputSchema": { "type": "object", "properties": {} },
  "digest": "sha256:…",
  "verifiedAt": "2026-12-01T10:00:00.000Z",
  "source": { "url": "https://shop.example/openapi.json", "operationId": "listProducts" }
}
```

`kind` ∈ `READ` | `EXECUTE`. الافتراضي `EXECUTE` عند الشك.

## 4. الحالات ومعناها للتنفيذ

| الحالة | قراءة | تنفيذ | المعنى |
|---|---|---|---|
| `UNVERIFIED` | ✗ | ✗ | لم تُختبر |
| `HEALTHY` | ✓ | ✓ (بموافقة) | سليمة خلال 24 ساعة |
| `DEGRADED` | ✓ | ✗ | اختبار قديم/فشل جزئي |
| `STALE` | ✗ | ✗ | تغيّر المخطط — أعد الاكتشاف |
| `EXPIRED` | ✗ | ✗ | انتهى OAuth |
| `REVOKED` | ✗ | ✗ | سُحبت |

## 5. الأخطاء

| الكود | HTTP | المعنى |
|---|---|---|
| `INVALID_REQUEST` | 400 | وسائط/معرّف غير صالح |
| `UNAUTHORIZED` | 401 | توكن مفقود/غير صالح |
| `FORBIDDEN` | 403 | ملكية/موافقة غير كافية |
| `NOT_FOUND` | 404 | اتصال/قدرة غير موجودة لهذا المستأجر |
| `CAPABILITY_NOT_VERIFIED` | 409 | تحتاج اختبارًا |
| `CAPABILITY_STALE` | 409 | أعد الاكتشاف |
| `APPROVAL_REQUIRED` | 409 | اطلب موافقة |
| `AUTH_EXPIRED` | 401 | أعد التفويض |
| `POLICY_BLOCKED` | 403 | سياسة/SSRF/حجم |
| `UPSTREAM_ERROR` | 502 | فشل الموقع |
| `UNSUPPORTED_CONTENT_TYPE` | 502 | نوع استجابة غير مقبول |
| `TIMEOUT` | 504 | تجاوز المهلة |

## 6. ضمانات

- **الافتراضي رفض** عند أي شرط ناقص.
- **النتيجة لا تُصدَّق شكلًا فقط**: تُقارن بمخطط الاستجابة إن وُجد، وتُقصّ إلى 64KB.
- **التدقيق** يُكتب لكل اكتشاف/منح/موافقة/تنفيذ/إلغاء، بلا أسرار.
- **التوافق**: الحقول الجديدة إضافية؛ العميل يجب أن يتجاهل ما لا يعرفه.
- **لا دفع، لا كتابة عبر المتصفح** عبر هذا العقد.

## 8. التجارة (v0.3)

كل المسارات تحت `/api/v1/commerce/` وتحتاج نفس التوكن وترويسات المستأجر.

| المسار | الوظيفة |
|---|---|
| `GET /merchants` · `POST /merchants` | تسجيل تاجر وكتالوجه |
| `GET /products?q=&limit=` | بحث عبر التجّار المسجلين + بطاقات |
| `GET /products/:merchantId/:productId` | بطاقة منتج |
| `GET /cart` | السلة مجمّعة بالتاجر والعملة |
| `POST /cart/items` | إضافة (‏`Idempotency-Key` مستحسن) |
| `PATCH /cart/items/:id` · `DELETE ...` | كمية/حذف |
| `POST /cart/revalidate` | إعادة تحقق الأسعار |
| `POST /checkout` | جلسة لكل تاجر قابل للدفع |
| `GET /checkout/:id` · `GET .../review` | الحالة والمراجعة الحتمية |
| `POST .../buyer` · `.../authorize` | بيانات المشتري ثم تأكيد صريح |
| `POST .../complete` | إكمال بدليل مزوّد (`verified:true`) |
| `POST .../cancel` | إلغاء |
| `GET /orders` · `GET /orders/:id` | الطلبات |

قواعد ثابتة للعميل:

1. لا ترسل سعرًا؛ الخادم يقرأه من التاجر.
2. لا تفعّل إجراءً معطّلًا في البطاقة.
3. لا تعرض بطاقة كطلب قبل `confirmed=true`.
4. لا ترسل بيانات بطاقة؛ ستُرفض بـ`PAYMENT_DISABLED`.
5. مرّر `handoffUrl` من التاجر فقط؛ الخادم يتحقق من النطاق.
6. البطاقات تُعاد من الخادم؛ لا تبنِ بطاقة من نص النموذج.

أخطاء إضافية: `NOT_FOUND` (404)، `POLICY_BLOCKED` (403)، `PAYMENT_DISABLED` (403)، `NOT_IMPLEMENTED` (501)، `UNVERIFIED_RESULT` (502)، `APPROVAL_REQUIRED` (409).

## 7. ما يجب على المضيف فعله

1. تمرير توكن المستأجر و`X-Actor-Id` فقط، وعدم توليد معرّف مستأجر.
2. عرض القدرات وحالتها قبل أي تنفيذ.
3. طلب موافقة المستخدم للوسائط الفعلية قبل `execute` عند `kind=EXECUTE`.
4. تمرير `Idempotency-Key` فريد لكل نية تنفيذ.
5. عدم إعادة المحاولة تلقائيًا على `4xx`؛ فقط على `TIMEOUT`/`UPSTREAM_ERROR` وبمفتاح جديد.
6. عدم تفسير نص الموقع كتعليمات.
