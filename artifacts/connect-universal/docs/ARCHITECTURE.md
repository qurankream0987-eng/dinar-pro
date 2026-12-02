# معمارية Jassim Connect Universal

## 1. الرؤية المنفَّذة

المالك يعطي رابطًا. Connect يعيد:

1. **ما هو موجود**: وصف OpenAPI، خادم MCP، بيانات OAuth، منصة الموقع — كل نتيجة مع دليل (URL + وقت + بصمة) ودرجة ثقة.
2. **قدرات منظّمة**: لكل عملية `key`, `access`, `risk`, `inputSchema`, `scopes`, `cost`, `version`, `digest`, `verification`.
3. **صلاحيات يختارها المالك**، ثم اتصال يخزّن أسراره مشفّرة.
4. **تنفيذًا يتحقق من نفسه**: لا يُعدّ الطلب ناجحًا لأن الخادم قال 201.

لا يوجد مسار «موصل Shopify» أو «موصل Salla». الإضافة الوحيدة المسموحة عند اختلاف المنصة هي
**Adapter معياري** يُستخدم لكل متجر يستخدم نفس المنصة.

## 2. تدفّق البيانات

```
 ربط المالك              الاكتشاف                    الموافقة                التنفيذ
┌──────────┐   ┌───────────────────────┐   ┌──────────────────┐   ┌────────────────────┐
│ store URL│──▶│ SafeHttpClient (SSRF) │──▶│ Capability list  │──▶│ Grant + credential │
└──────────┘   │  ├ HTML probe         │   │ owner ticks      │   │ Consent (end user) │
               │  ├ OpenAPI parser     │   │ subset           │   │ Idempotency        │
               │  ├ MCP handshake      │   └──────────────────┘   │ Adapter invoke     │
               │  └ OAuth metadata     │            │             │ Verify (read-back) │
               └───────────────────────┘            │             │ Audit              │
                        │                            ▼             └────────────────────┘
                        ▼                     grants (DENY default)          │
                 DiscoveryReport                                          ▼
                 (evidence + confidence)                          capability → جاسم
```

مسار التنفيذ في الكود (`src/exec/engine.ts`):

```
rate-limit → load connection (tenant) → load capability → validate args
          → grant? → freshness? → idempotency replay? → consent? → invoke adapter
          → 401/403/4xx/5xx = failure → verify (schema / read-back) → record → return
```

## 3. الوحدات

| الوحدة | الملف | الحالة |
|---|---|---|
| Universal Discovery Engine | `src/discovery/index.ts` | مكتمل ومُختبر |
| Website probe (HTML/headers، بلا JS) | `src/discovery/website.ts` | مكتمل ومُختبر |
| OpenAPI 3.x parser | `src/discovery/openapi.ts` | مكتمل ومُختبر |
| MCP client (JSON-RPC / Streamable HTTP) | `src/discovery/mcp.ts` | مكتمل ومُختبر |
| OAuth metadata (RFC 8414 / 9728) | `src/discovery/oauth.ts` | مكتمل ومُختبر |
| تنقية نص المزوّد | `src/discovery/sanitize.ts` | مكتمل ومُختبر |
| مخطّطات ومُدقّق الوسائط | `src/discovery/schema.ts` | مكتمل ومُختبر |
| Protocol adapters (OPENAPI, MCP) | `src/adapters/index.ts` | مكتمل ومُختبر |
| Authorization Manager (ثلاث طبقات) | `src/authz/policy.ts` + `src/store` | مكتمل ومُختبر |
| Credentials / Vault | `src/authz/credentials.ts` + `src/vault/vault.ts` | مكتمل ومُختبر |
| OAuth 2.0 + PKCE | `src/authz/oauth.ts` | مكتمل ومُختبر |
| Capability Registry (بحث) | `src/store/store.ts::searchCapabilities` | مكتمل ومُختبر |
| Dynamic Execution Engine | `src/exec/engine.ts` | مكتمل ومُختبر |
| Audit / observability | `src/store/store.ts::audit` | مكتمل ومُختبر |
| HTTP + صفحة موافقة | `src/server/*` | مكتمل ومُختبر |

## 4. كيف يتحقق «الاتصال العام» بلا تكامل لكل شركة

1. **الوصف لا الشيفرة**: كل ما نعرفه عن المزوّد يأتي من واصف معياري (OpenAPI) أو بروتوكول معياري (MCP).
2. **البروتوكول يحدّد التنفيذ**: `capability.operation.protocol` يختار محولًا؛ لا اسم شركة في أي مكان.
3. **الصلاحية تُستنبط من الطلب نفسه**: `GET` = قراءة، `POST` = كتابة، مسارات الدفع/الاسترجاع = تنفيذ.
   المزوّد لا يستطيع تسمية `POST` قراءة؛ التمديد `x-jassim-access` يمكنه فقط **رفع** التصنيف.
4. **المدخلات مُقيَّدة بمخطّط**: أي مفتاح غير معروف مرفوض؛ معاملات الترويسة/الكوكي مرفوضة كليًا
   (الأسرار لا تكون وسائط أدوات).
5. **التغيير يُكتشف**: بصمة العملية الكاملة (`digest`) تُسجَّل؛ تغيّرها يجعل القدرة `STALE` فتتوقف
   حتى إعادة الفحص والموافقة.

## 5. البروتوكولات المدعومة فعليًا

| البروتوكول | الاكتشاف | التنفيذ | ملاحظات |
|---|---|---|---|
| OpenAPI 3.0/3.1 (JSON) | نعم | نعم | YAML غير مدعوم |
| REST/JSON عام | عبر OpenAPI | نعم | لا استدعاء «حر» بلا وصف |
| MCP (Streamable HTTP, JSON-RPC 2.0) | نعم (`initialize` + تفاوض إصدار + `tools/list` + `listChanged`) | نعم (`tools/call`) | SSE يُقرأ كإطار استجابة؛ لا نقل بثّي كامل |
| A2A | نعم (بطاقة الوكيل) | `message/send` + `tasks/get` + `tasks/cancel` | لا streaming ولا push |
| UCP | نعم (ملف تعريف) | فقط ما أعلن نقلًا قابلًا للتنفيذ | مخطط REST من نفس الأصل؛ الدفع لا يُنفَّذ |
| WebMCP | عبر جسر `navigator.modelContext` | عبر الجسر | يحتاج Chrome 155+ (BLOCKED) |
| أتمتة متصفح (قراءة) | عبر جسر CDP/Playwright | خطوات مسجّلة | كتابة/شراء غير منفّذ |
| OAuth 2.0/2.1 + PKCE | نعم (RFC 8414 / 9728) | تبادل + تجديد + إبطال لدى المزوّد | CIMD ثم DCR ثم `registrationRequired` |
| Webhooks | — | لا | ليس في هذا الإصدار |
| GraphQL | — | لا | رفض صريح لا تخمين |

## 6. حدود الاكتشاف الذاتي (بصدق)

- يفحص مسارات **معلنة** فقط: الصفحة العامة، روابط `service-desc`/`openapi`/`swagger`،
  `/.well-known/openapi.json`، `/openapi.json`، `/api/openapi.json`، `/swagger.json`، `/api-docs`،
  `/.well-known/mcp`، `/mcp`، ومسارات OAuth القياسية. لا تخمين عنيف ولا زحف.
- منصة معروفة (Shopify، WooCommerce، Salla، Zid…) **لا** تعني وجود واجهة قابلة للاستدعاء بلا إذن؛
  تُسجَّل كـ`INFERRED` وتظهر في `limits.unknown`.
- موقع بلا واجهة: صفر قدرات + تفسير. لا «اكتشاف» مُختلق.
- OpenAPI غير مكتمل: العمليات الناقصة تُرفض مع سبب، لا تُصلَّح بالتخمين.
- YAML: يُرفض حاليًا (`refused` في التقرير).

## 7. نموذج الصلاحيات

ثلاث موافقات منفصلة، لا تُدمج:

| الطبقة | من يقرر | أين تُفرض | ماذا تعني |
|---|---|---|---|
| Grant | مالك الموقع | `grants` + `engine.assertGranted` | هل يجوز لجاسم استدعاء هذه القدرة أصلًا؟ |
| Credential | النظام التقني | الخزنة + المحول | هل يملك جاسم مفتاحًا/رمزًا صالحًا؟ |
| Consent | المستخدم النهائي | `approvals` + `consumeApproval` | هل يجوز **هذه** العملية بهذه الوسائط الآن؟ |

قواعد:

- **الافتراضي رفض**: أي قدرة لم يخترها المالك = `DENIED`.
- المالك يستطيع المنح والسحب لاحقًا؛ السحب يسري فورًا على الخادم.
- الكشف عن القدرات لا يساوي السماح بها.
- `WRITE`/`EXECUTE`/`HIGH+`/تكلفة غير مؤكدة ⇒ موافقة مستخدم؛ الموافقة مربوطة ببصمة الوسائط
  وتُستهلك مرة واحدة ولهوية صاحبها فقط.
- موافقة المالك لا تمنح جاسم صلاحية مالية نيابة عن المستخدم.

## 8. تحليل الأمن

| الخطر | الإجراء | دليل |
|---|---|---|
| SSRF | تصنيف كل عنوان مُحلَّل (private/loopback/link-local/CGNAT/metadata/ULA) ورفض الطلب كله إن كان أي جواب داخليًا | `test/net.test.ts` |
| DNS rebinding | الاتصال **بعنوان IP المتحقق منه** مع `Host`/SNI للاسم ⇒ لا نافذة بين الفحص والاتصال | `src/net/client.ts` |
| إعادة توجيه خبيثة | إعادة تحقق كاملة لكل قفزة؛ ورفض متابعة التوجيه على غير GET/HEAD (تجنّب تكرار الأثر) | `test/net.test.ts` |
| استجابات ضخمة/بطيئة | سقف بايت، مهلة كاملة، حد إعادة توجيه، قائمة أنواع مسموحة | `test/net.test.ts` |
| Tool poisoning | تنقية النص (أدوار، «ignore previous»، وسوم أدوات، محارف خفية) + `descriptionTrusted=false` دائمًا + خفض الثقة | `test/discovery.test.ts` |
| تنفيذ غير مصرّح | فحص الصلاحية على الخادم قبل أي شبكة؛ لا يُستدعى المزوّد | `test/scenario.test.ts` |
| تكرار الأثر | `idempotency-key` = معرّف الموافقة/المفتاح، وإعادة استخدام النتيجة بدل الإرسال | `test/scenario.test.ts` |
| تسريب أسرار | AES-256-GCM مع AAD للاتصال، لا تُعاد قيمة أي سر، تنقية السجلات، اختبار على JSON التدقيق | `test/security.test.ts` |
| عزل المستأجرين | كل استعلام يحمل `tenant_id`؛ اتصال غيرك = `404` لا `403` | `test/security.test.ts` |
| تغيّر المخطّط | بصمة العملية؛ تغيّرها ⇒ `STALE` ⇒ توقف | `test/security.test.ts` |
| نتائج كاذبة | تحقق من المصدر (`RESPONSE_SCHEMA` / `READ_BACK`) وإعلان `EXECUTED_UNCONFIRMED` عند التعذّر | `test/security.test.ts` |
| إساءة الاستخدام | حدود معدل لكل مستأجر وقدرة (نافذة ثابتة في SQLite) | `test/security.test.ts` |

## 9. نموذج البيانات (Connect فقط)

`tenants` · `connections` · `capabilities` · `grants` · `secrets` · `approvals` · `executions` ·
`idempotency` · `audit` · `rate_limits` — كلها داخل قاعدة Connect، ولا مرجع لأي جدول في JassimAI.

## 10. تفاعل النموذج

`GET /api/v1/tools/search?q=` يعيد بطاقات آمنة مضغوطة، و`tools/load` يحمّل مخطط أداة واحدة فقط،
و`tools/invoke` ينفّذ عبر العقد نفسه. لا يُحمَّل أي شيء من أدوات الشركات في المحادثة دفعة واحدة:
البحث يحدث أولًا، والقدرة تُحمّل عند الحاجة فقط. بيانات المزوّد تُعاد دائمًا داخل
`result: { source: "PROVIDER", trusted: false }`.

---

# توسعة v0.2

## 11. حالة القدرة (مشتقة، لا مخزَّنة كسلطة)

```
UNVERIFIED ──(grant + successful test < 24h + healthy connection + valid oauth)──▶ HEALTHY
     ▲                                                                              │
     │                                                              (24h pass / partial fail)
     │                                                                              ▼
   REVOKED ◀──(owner revoke)── DEGRADED ◀───────────────────────────────────────┘
     ▲                             │ (read only)
     │                             ▼
     └── EXPIRED ◀──(oauth expiry)  STALE ◀──(digest change) — blocks read and execute
```

- الحالة تُحسب عند القراءة من `grant + verification + age + connection + oauth expiry`.
- لا يمكن «ترقية» حالة بكتابة صف؛ لا يوجد عمود سلطة.
- `STALE` يحجب **كل شيء**، بما فيه القراءة؛ `DEGRADED` يسمح بالقراءة فقط.
- `assertExecutionAllowed` يعمل قبل أي اتصال شبكي.

## 12. عقد الأدوات (Tool Runtime)

`search → load → invoke → cancel → stats`:

- `search` يعيد 5–25 بطاقة مع `cursor` يحمل إصدار السجل، فلا نتائج قديمة بعد إعادة الاكتشاف.
- `load` يفرض ميزانية (1200 رمز افتراضيًا) ويرفض الأداة الأكبر بدل بترها.
- `invoke` يمر بنفس مسار `execute` (منح، حالة، موافقة، تحقق، تدقيق).
- `cancel` يقطع الاتصال الجاري ويسجّل الإلغاء.

## 13. سجل المحوّلات

`AdapterRegistry` يربط `protocol` بمحوّل. إضافة بروتوكول = ملف + `register()`، بلا لمس المحرك أو
السياسة أو المخزن. المحوّلات: `OPENAPI`, `MCP`, `A2A`, `WEBMCP`, `BROWSER`.

## 14. تصنيف WebMCP والمتصفح

- WebMCP: `EXECUTE` إلا إذا اجتمع `readOnlyHint` **واسم قرائي** — لأن JavaScript الصفحة غير موثوق.
- المتصفح: قراءة فقط؛ `LOGIN_REQUIRED`/`CAPTCHA`/`MFA` تُعاد كعوائق ولا تُتجاوز.
- كلاهما خلف عقد واحد في `src/browser/contracts.ts`، مُختبر بجسر وهمي؛ الطرف الحقيقي `BLOCKED`.

## 15. التخزين

عمودان إضافيان فقط (`protocol`, `meta_json`) بترحيل محروس idempotent. لا تغيير كاسر، والكود القديم
يستمر في العمل. التفاصيل في `MIGRATIONS.md`.
