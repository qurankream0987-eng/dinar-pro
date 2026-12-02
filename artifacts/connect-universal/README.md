# Jassim Connect — Universal Self-Discovery & Integration Engine

محرك اتصال واكتشاف عام: يعطيه المالك رابط موقعه، فيكتشف ما هو **موجود فعلاً** (OpenAPI، MCP، A2A،
UCP، WebMCP، أتمتة متصفح قرائية)، يحوّله إلى «قدرات» منظّمة بحالات مشتقة، يعرضها على المالك
ليختار منها، ثم ينفّذ فقط ما مُنح، ويتحقق من النتيجة من مصدرها.

> **المبدأ:** محرك عام واحد، لا موصل لكل شركة.
> **الحالة:** v0.3.0 — 133 اختبارًا ناجحًا، صفر اعتماديات production، محرك تجارة موحّد
> (منتجات/سلة/دفع مُنسَّق/طلبات). التصنيف الكامل في
> [`docs/FINAL_ACCEPTANCE_REPORT.md`](docs/FINAL_ACCEPTANCE_REPORT.md) و
> [`docs/ACCEPTANCE_TEST_REPORT.md`](docs/ACCEPTANCE_TEST_REPORT.md).

## التشغيل

```bash
bun install
bun test            # 133 اختبارًا (SSRF، حقن، عزل، إلغاء، تحقق، أداء، OAuth، تجارة)
bun run scenario    # عرض السيناريو الكامل خطوة بخطوة
bun run verify      # typecheck + lint + secrets + test + acceptance + commerce + bench
bun run acceptance  # تصنيف كل نمط موقع: REAL / SIMULATED / BLOCKED
bun run commerce    # سيناريو تجارة كامل: منتج → سلة → مراجعة → تسليم → طلب
bun run bench       # قياس الاكتشاف والبحث والتحميل
```

تشغيل الخدمة:

```bash
export CONNECT_VAULT_KEY="$(head -c32 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=')"   # 32 بايت
export CONNECT_ADMIN_TOKEN="...": # الرمز الذي يقدّمه مضيف JassimAI
export CONNECT_ALLOW_BOOTSTRAP=1   # للتطوير فقط: يسمح بإنشاء مستأجر
bun run start                      # http://127.0.0.1:8787
```

متغيّرات البيئة:

| المتغيّر | الغرض |
|---|---|
| `CONNECT_VAULT_KEY` | مفتاح AES-256-GCM (base64url، 32 بايت). إلزامي. |
| `CONNECT_ADMIN_TOKEN` | الرمز المشترك مع مضيف JassimAI (`x-connect-token`). |
| `CONNECT_DB` | مسار SQLite (افتراضيًا `data/connect.db`). |
| `PORT` | المنفذ (افتراضيًا 8787، مربوط على `127.0.0.1`). |
| `CONNECT_ALLOW_BOOTSTRAP` | `1` = يسمح بـ`POST /api/v1/tenants` (تطوير فقط). |
| `CONNECT_ALLOW_DEV_VAULT` | `1` = خزنة تطويرية بلا مفتاح (تطوير فقط). |
| `CONNECT_LOG` | `1` = سجلات تصحيح. |

## واجهة HTTP

كل الطلبات تحت `/api/v1` تحتاج `x-connect-token` و`x-tenant-id` و`x-actor-id`.
المعرّفات تأتي من المضيف؛ Connect لا يخترع هوية مستخدم.

| المسار | الوظيفة |
|---|---|
| `POST /api/v1/discover` | فحص رابط وإرجاع تقرير الاكتشاف (بلا اتصال وبلا تنفيذ). |
| `POST /api/v1/connections` | إنشاء اتصال + منح الصلاحيات المختارة + ختم بيانات الاعتماد. |
| `GET /api/v1/connections` · `GET /api/v1/connections/:id` | قراءة الاتصالات والقدرات وحالتها. |
| `PATCH /api/v1/connections/:id/grants` | منح/سحب صلاحية قدرة واحدة. |
| `POST /api/v1/connections/:id/credentials` | ختم مفتاح (Bearer / API key / Basic) في الخزنة. |
| `POST /api/v1/connections/:id/oauth/start` · `GET /oauth/callback` | تفويض OAuth 2.0 + PKCE. |
| `DELETE /api/v1/connections/:id` | إلغاء الاتصال وإبطال الأسرار والصلاحيات. |
| `GET /api/v1/tools?q=` | سجل القدرات (للبحث من جاسم قبل التحميل). |
| `POST /api/v1/approvals` · `POST /api/v1/approvals/:id/decision` | موافقة المستخدم النهائي على عملية حساسة. |
| `POST /api/v1/execute` | تنفيذ قدرة ممنوحة والتحقق من نتيجتها. |
| `GET /api/v1/executions` · `GET /api/v1/audit` | سجل التنفيذ والتدقيق. |
| `GET /api/v1/tools/search?q=` · `GET /api/v1/tools/load?key=` | بحث متدرج وتحميل أداة واحدة (ميزانية رموز). |
| `POST /api/v1/tools/invoke` · `GET /api/v1/tools/stats` | تنفيذ عبر العقد الموحّد وإحصاء الحالات. |
| `POST /api/v1/execute/:id/cancel` | قطع تنفيذ جارٍ. |
| `POST /api/v1/connections/:id/a2a/tasks/:taskId/cancel` | إلغاء مهمة A2A لدى الوكيل. |
| `DELETE /api/v1/connections/:id/oauth` · `POST .../refresh` | إبطال لدى المزوّد وتجديد التوكن. |
| `GET /connect/:connectionId?tenant=` | صفحة موافقة المالك (مربّعات اختيار للصلاحيات). |
| `GET /api/v1/health` | فحص حياة بلا هوية. |

مثال:

```bash
curl -s -X POST http://127.0.0.1:8787/api/v1/discover \
  -H 'x-connect-token: dev-token' -H 'x-tenant-id: 11111111-1111-1111-1111-111111111111' \
  -H 'x-actor-id: owner' -H 'content-type: application/json' \
  -d '{"url":"https://example.com"}' | head -40
```

## بنية الحزمة

```
src/core/      أخطاء مُصنّفة، بصمات sha256، سجلات مُنقّاة، أنواع القدرات والحالات
src/net/       حارس SSRF (تصنيف العناوين) + عميل HTTP آمن (تثبيت IP، إعادة تحقق، حدود، signal)
src/discovery/ اكتشاف: صفحة، OpenAPI 3، MCP، A2A، UCP، WebMCP، متصفح، OAuth، تنقية، مخططات
src/adapters/  محولات البروتوكول: OPENAPI، MCP، A2A، WEBMCP، BROWSER (سجل محولات)
src/authz/     سياسة الصلاحيات، الخزنة، المنح، OAuth (CIMD/DCR/إبطال)
src/registry/  اشتقاق حالة القدرة، سقف 24 ساعة، كاش بإصدارات
src/exec/      محرك التنفيذ + التحقق من النتيجة + مفتاح التكرار + فحص الحالة
src/runtime/   عقد الأدوات: search/load/invoke/cancel/stats + ميزانية رموز
src/browser/   عقود جسور WebMCP والمتصفح
src/store/     SQLite معزول (tenant-scoped)، تدقيق، حدود معدل، ترحيل محروس
src/server/    HTTP + صفحة موافقة بلا أطر عمل
test/          مزوّدون وهميون وجسور + 85 اختبارًا
```

التفاصيل الكاملة في [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

| الوثيقة | المحتوى |
|---|---|
| [`FINAL_ACCEPTANCE_REPORT.md`](docs/FINAL_ACCEPTANCE_REPORT.md) | تقرير القبول 15 بندًا والتصنيف النهائي |
| [`ACCEPTANCE_EVIDENCE.md`](docs/ACCEPTANCE_EVIDENCE.md) | مخرجات التشغيل الحرفية وربط كل اختبار إلزامي |
| [`THREAT_MODEL.md`](docs/THREAT_MODEL.md) | الأصول والمهاجمون والحدود والمعالجات |
| [`INTEGRATION_CONTRACT.md`](docs/INTEGRATION_CONTRACT.md) | عقد HTTP للمضيف والأخطاء والحالات |
| [`OWNER_INTERVENTION_REPORT.md`](docs/OWNER_INTERVENTION_REPORT.md) | كل خطوة بشرية مطلوبة ولماذا |
| [`PERFORMANCE.md`](docs/PERFORMANCE.md) · [`DEPENDENCIES.md`](docs/DEPENDENCIES.md) | أرقام مقيسة وتكلفة صفر |
| [`KNOWN_LIMITATIONS.md`](docs/KNOWN_LIMITATIONS.md) · [`MIGRATIONS.md`](docs/MIGRATIONS.md) | ما لا يعمل والترحيل |
| [`FINAL_ARCHITECTURE.md`](docs/FINAL_ARCHITECTURE.md) · [`ADAPTER_DEVELOPMENT_GUIDE.md`](docs/ADAPTER_DEVELOPMENT_GUIDE.md) | المعمارية النهائية ودليل المحوّلات |
| [`MERCHANT_PRODUCT_CONTRACT.md`](docs/MERCHANT_PRODUCT_CONTRACT.md) · [`MERCHANT_BRANDING_AND_PROVENANCE.md`](docs/MERCHANT_BRANDING_AND_PROVENANCE.md) | عقد المنتج وهوية التاجر |
| [`SECURITY_REVIEW.md`](docs/SECURITY_REVIEW.md) · [`REAL_VS_SIMULATED_CAPABILITY_MATRIX.md`](docs/REAL_VS_SIMULATED_CAPABILITY_MATRIX.md) | المراجعة الأمنية ومصفوفة الحقيقي/المحاكى |
| [`CLAUDE_REVIEW_HANDOFF.md`](docs/CLAUDE_REVIEW_HANDOFF.md) | التداخل مع Connect Core وقرارات المراجعة |

## التجارة (v0.3)

```bash
curl -s -X POST http://127.0.0.1:8787/api/v1/commerce/merchants \
  -H 'x-connect-token: dev-token' -H 'x-tenant-id: 11111111-1111-1111-1111-111111111111' \
  -H 'x-actor-id: owner' -H 'content-type: application/json' \
  -d '{"name":"متجر","domain":"shop.example","checkoutBaseUrl":"https://shop.example/checkout","products":[{"id":"p1","title":"منتج","price":{"amount":12900,"currency":"SAR"},"availability":"IN_STOCK"}]}'
```

ثم: `GET /api/v1/commerce/products?q=` → `POST /cart/items` → `POST /checkout` → `GET /checkout/:id/review` → `POST .../authorize` → `POST .../complete`.

- السعر والعملة والتوفر من الخادم فقط.
- شعار التاجر من نطاق موثّق؛ وإلا بديل محايد.
- سلة واحدة بواجهة واحدة، لكن لكل تاجر سلة فرعية وجلسة دفع مستقلة.
- **الدفع معطّل**: لا بطاقة، ولا محفظة، ولا تنفيذ مالي؛ تسليم لصفحة التاجر فقط.
- العقود: [`CHECKOUT_ORCHESTRATION_CONTRACT`](docs/CHECKOUT_ORCHESTRATION_CONTRACT.md) · [`CONVERSATION_PRODUCT_CARD_CONTRACT`](docs/CONVERSATION_PRODUCT_CARD_CONTRACT.md) · [`UNIVERSAL_CART_ARCHITECTURE`](docs/UNIVERSAL_CART_ARCHITECTURE.md).

## ما لا يفعله (بصدق)

- لا يخترع واجهة لموقع لا ينشر واجهة. الموقع بلا API = صفر قدرات + تفسير صريح.
- لا يدعم OpenAPI بصيغة YAML ولا GraphQL حتى الآن.
- لا يستقبل Webhooks، ولا يبثّ A2A streaming، ولا ينفّذ دفعًا.
- لا ينفّذ دفعًا ولا يحفظ بطاقة؛ الدفع `DISABLED` بقرار المالك.
- Shopify/Salla/UCP محوّلات عقود مُختبرة بحمولات، لا اتصال تاجر حقيقي.
- WebMCP وأتمتة المتصفح يعملان عبر عقد جسر مُختبر بطرفية وهمية؛ Chrome 155+ يحتاج متصفح المالك.
- لا يملك نظام محادثة أو بطاقات أو دفع؛ تلك تبقى في JassimAI.
- أي مزوّد حقيقي يحتاج بيانات اعتماد المالك — مُصنَّف `BLOCKED` لا مُدَّعى.
