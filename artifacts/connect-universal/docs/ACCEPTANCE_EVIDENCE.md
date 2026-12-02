# سجل الأدلة — ما شُغِّل فعلًا ومخرجاته

كل ما هنا مأخوذ من تشغيل حقيقي على هذا الجهاز. لا نتيجة مُدَّعاة.

## 1. الاختبارات

```
$ bun test
 85 pass
 0 fail
 439 expect() calls
Ran 85 tests across 13 files. [14.19s]
```

الملفات: `net`, `discovery`, `security`, `scenario`, `server`, `store`, `mcp`, `registry`, `runtime`, `universal`, `browser`, `oauth-advanced`, `performance`, `e2e`, `hardening` (13 ملفًا نشطًا).

## 2. الأنواع

```
$ bun x tsc --noEmit
tsc=0
```

`strict` + `noUncheckedIndexedAccess`، بلا `any` غير مقصود، بلا `@ts-ignore`.

## 3. التدقيق الساكن

```
$ bun run lint
{ "files": 60, "rules": 7, "violations": 0 }

$ bun run secrets
{ "patterns": 7, "findings": 0, "localEnvFilesPresent": 0 }
```

## 4. القبول المصنَّف (مواقع حقيقية محليًا + محاكاة)

```
$ bun run acceptance

STYLE         | LABEL     | EVIDENCE
OPENAPI       | REAL      | 9 capabilities · read EXECUTED (RESPONSE_SCHEMA) · write EXECUTED confirmed=true
MCP           | REAL      | 3 tools · loaded 1 schemas · call ok · RESPONSE_SCHEMA
A2A           | REAL      | 3 skills · task task-30c21… state=completed · confirmed=false
UCP           | REAL      | profile 2026-04-08 · 2 declared · 1 mapped to a transport · payments not executed
WEBMCP        | SIMULATED | 2 page tools · EXECUTED via authorized bridge
BROWSER       | SIMULATED | 2 read-only page capabilities · EXECUTED · obstacle handling tested separately
REAL VENDOR   | BLOCKED   | لم يُختبر أي مزوّد حقيقي: لا توجد بيانات اعتماد sandbox من المالك.
CHROME WEBMCP | BLOCKED   | متصفح Chrome 155+ غير متاح لهذه الجلسة؛ العقد مُختبر بجسر وهمي فقط.
```

**لماذا `SIMULATED` ليست فشلًا:** العقد نفسه (قراءة/تنفيذ/عوائق) مُختبر؛ ما ينقص هو الطرف الحقيقي (Chrome/صفحة تاجر)، وهو مُعلن `BLOCKED` لا مُدَّعى.

## 5. الأداء

```
$ bun run bench --write
discovery  p50 132.99 ms  p95 392.89 ms   (5 runs)
search     p50 1.17 ms    p95 4.58 ms     (200 runs, 1000 capabilities)
registry   255,258 tokens vs 67 for one tool  (99.97% reduction)
concurrency 20 calls → 265.98 ms total / 13.3 ms per call
```

محفوظة في `docs/performance.json`.

## 6. فحص حي للخدمة

شُغّلت على `127.0.0.1:8788` بمتغيرات تطوير (`CONNECT_ALLOW_DEV_VAULT`, `CONNECT_ADMIN_TOKEN`, `CONNECT_ALLOW_BOOTSTRAP`):

| الطلب | النتيجة |
|---|---|
| `GET /api/v1/health` | `200 {"ok":true,"service":"jassim-connect"}` |
| `GET /api/v1/tools/search` برمز | `200` بقدرات وحالات صحيحة |
| `GET /api/v1/tools/stats` برمز | `200` بأعداد الحالات |
| نفس الطلب بلا رمز | `401` |
| bootstrap لمستأجر | نجح مرة واحدة؛ المحاولة الثانية مرفوضة |

أُوقف الخادم بعد الفحص (`taskkill` على PID المستمع)، ولا مستمع متبقٍ على المنفذ.

## 7. خريطة الاختبارات الإلزامية

| المطلوب | الملف | ما يثبته |
|---|---|---|
| SSRF | `hardening.test.ts`, `security.test.ts`, `net.test.ts` | رفض loopback/private/metadata، إعادة الفحص بعد redirect، حدود الحجم والمهلة |
| DNS rebinding | `net.test.ts` + بناء `client.ts` | الاتصال بالعنوان المتحقق منه لا بالاسم |
| Tool poisoning | `hardening.test.ts`, `discovery.test.ts` | شطب التعليمات، رفض الوصف المشبوه، `descriptionTrusted=false` |
| عزل المستأجرين | `server.test.ts`, `hardening.test.ts` | مستأجر ثانٍ لا يرى/ينفّذ، و`404` لا `403` |
| الإلغاء | `e2e.test.ts`, `universal.test.ts` | قطع تنفيذ جارٍ، وإلغاء مهمة A2A لدى الوكيل |
| الفشل والتعافي | `security.test.ts` | 500 = فشل، والمحاولة التالية تنجح |
| تحقق النتائج | `security.test.ts`, `e2e.test.ts` | 201 بلا أثر ⇒ `EXECUTED_UNCONFIRMED`؛ قراءة عكسية تؤكد |
| موقع بلا API | `discovery.test.ts` + acceptance | صفر قدرات + تفسير، بلا اختلاق |
| API غير موثقة | `discovery.test.ts` | رفض العمليات الناقصة بسبب، لا تخمين |
| تكلفة مجهولة | `security.test.ts` | موافقة إلزامية للكتابة/التنفيذ |
| تغيّر المخطط | `security.test.ts`, `registry.test.ts` | digest مختلف ⇒ `STALE` ⇒ حجب حتى القراءة |
| الأداء | `performance.test.ts`, bench | بحث تحت 5ms p95 على 1000 قدرة، تقليل رموز 99.97% |
| WebMCP | `browser.test.ts` | قراءة/تنفيذ عبر جسر، قاعدة `readOnlyHint` + اسم قرائي |
| UCP | `universal.test.ts` | ملف تعريف، نقل مُعلَن فقط، مخطط من نفس الأصل، دفع لا يُنفَّذ |
| A2A | `universal.test.ts` | بطاقة، `message/send`، `input-required`، `tasks/cancel` |
| MCP | `mcp.test.ts`, `universal.test.ts` | تفاوض إصدار، `tools/list` + cursor، `tools/call` |
| OAuth | `oauth.test.ts`, `oauth-advanced.test.ts` | PKCE، CIMD، DCR، انتهاء، إبطال، فشل التسجيل |

## 8. ما لم يُشغَّل

- أي مزوّد حقيقي على الإنترنت (لا بيانات اعتماد).
- Chrome 155+ WebMCP (لا متصفح تجريبي في الجلسة).
- اختبار حمل متعدد العمليات.
- مراجعة بصرية لصفحة الموافقة (لم تُفتح في متصفح؛ HTML مُختبر عبر الطلبات فقط).

هذه البنود `BLOCKED` أو `NOT TESTED`، وليست نجاحًا ضمنيًا.
