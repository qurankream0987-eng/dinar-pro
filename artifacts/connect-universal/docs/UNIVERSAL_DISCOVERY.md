# الاكتشاف العام

## 1. ما يعنيه «اكتشاف»

فحص ما **ينشره** الموقع فعلًا، لا تخمين ما قد يملكه. المدخل رابط؛ المخرج تقرير فيه دليل لكل ادعاء.

| الطريقة | المسار/الآلية | ما تُنتجه | الحالة |
|---|---|---|---|
| OpenAPI 3.0/3.1 | `openapi.json`, `swagger.json`, `/api-docs`, روابط الصفحة | عمليات، مخططات، scopes | REAL مُختبر |
| MCP | `POST initialize` ثم `tools/list` | أدوات، مخططات، إصدار | REAL مُختبر |
| OAuth metadata | `/.well-known/oauth-authorization-server`, `oauth-protected-resource` | endpoints، طرق تسجيل العميل | REAL مُختبر |
| A2A | `/.well-known/agent-card.json`, `agent.json` | مهارات، نقل، وكيل | REAL مُختبر |
| UCP | `/.well-known/ucp` | ملف تعريف، قدرات، نقل REST | REAL مُختبر |
| WebMCP | `navigator.modelContext` عبر جسر | أدوات الصفحة | SIMULATED |
| متصفح | جسر خطوات مقروءة | قدرات قراءة، عوائق | SIMULATED |
| تكوين صريح | تاجر يزوّد manifest/endpoint | قدرات معلنة | REAL (بيانات محلية) |

## 2. مخرجات التقرير

لكل قدرة: `key`, `name`, `access`, `risk`, `inputSchema`, `scopes`, `cost`, `digest`, `verification`, `evidence`, `state`، ومصدر العملية الدقيق.

وللتقرير: `site` (url/hostname/platform)، `protocols`، `capabilities`، `limits.unknown`، `limits.refused`، `ownerActions`.

## 3. هوية الخدمة والتاجر

- هوية الخدمة = المضيف + الواصفات المُلتقطة، لا العلامة التجارية.
- هوية التاجر تُتحقق عبر: DNS TXT، أو ملف `/.well-known`، أو كتالوج موقّع. أي وسيلة أخرى ⇒ `verified:false` و`method:"NONE"`.
- المنصة (Shopify/Salla/…) تُسجَّل `INFERRED` ولا تُنشئ قدرة.

## 4. قواعد صلبة

1. الاكتشاف **لا يمنح** صلاحية. كل قدرة تبدأ `UNVERIFIED`.
2. لا تُستنتج كتابة من قراءة. `GET` قراءة؛ `POST` كتابة/تنفيذ.
3. لا تُنفَّذ أداة لأنها وُجدت.
4. قدرة غير مدعومة تبقى `UNSUPPORTED` أو غائبة، لا تُختلق.
5. المحتوى الخارجي بيانات: يُعقَّم ويُقصّ ولا يصبح تعليمة.
6. المسارات غير المعلنة لا تُزحف.

## 5. لماذا لا يكتشف بعض المواقع

| الحالة | النتيجة |
|---|---|
| صفحة تعريفية بلا واجهة | 0 قدرات + تفسير `NO_TECHNICAL_INTERFACE` |
| API غير موثّقة | العمليات الناقصة تُرفض بسبب |
| منصة تجارية بلا تفويض | تُسجَّل كمنصة معروفة فقط، لا قدرات |
| WebMCP بلا Chrome | `BLOCKED`، لا ادعاء |
| واجهة على مسار غير مرتبط | لا تُكتشف — قيد مقصود |

## 6. الحالة الحقيقية مقابل المحاكاة

| النمط | التصنيف | الدليل |
|---|---|---|
| OpenAPI محلي | REAL | `test/discovery.test.ts` |
| MCP محلي | REAL | `test/mcp.test.ts` |
| A2A محلي | REAL | `test/universal.test.ts` |
| UCP محلي | REAL | `test/universal.test.ts` |
| OAuth محلي | REAL | `test/oauth*.test.ts` |
| WebMCP/Chrome | SIMULATED/BLOCKED | جسر وهمي |
| مزوّد إنترنت حقيقي | BLOCKED | لا اعتماد |

## 7. ملفات التنفيذ

`src/discovery/index.ts` (المنسّق)، `openapi.ts`, `mcp.ts`, `a2a.ts`, `ucp.ts`, `webmcp.ts`, `browser.ts`, `oauth.ts`, `sanitize.ts`, `schema.ts`, `website.ts`.
