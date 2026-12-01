# Jassim Connect — Universal Self-Discovery & Integration Engine

محرك اتصال واكتشاف عام: يعطيه المالك رابط موقعه، فيكتشف ما هو **موجود فعلاً** (OpenAPI، MCP، OAuth،
واجهات REST)، يحوّله إلى «قدرات» منظّمة، يعرضها على المالك ليختار منها، ثم ينفّذ فقط ما مُنح،
ويتحقق من النتيجة من مصدرها.

> **المبدأ:** محرك عام واحد، لا موصل لكل شركة.

## التشغيل

```bash
bun install
bun test            # 36 اختبارًا (SSRF، اكتشاف، صلاحيات، عزل، فشل، تحقق)
bun run scenario    # عرض السيناريو الكامل خطوة بخطوة
bun run typecheck   # tsc --noEmit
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
src/core/      أخطاء مُصنّفة، بصمات sha256، سجلات مُنقّاة، أنواع القدرات
src/net/       حارس SSRF (تصنيف العناوين) + عميل HTTP آمن (تثبيت IP، إعادة تحقق، حدود)
src/discovery/ اكتشاف: صفحة، OpenAPI 3، MCP، OAuth، تنقية نص المزوّد، مخططات مُقيّدة
src/adapters/  محولات البروتوكول: OPENAPI، MCP (إضافة بروتوكول = ملف واحد + تسجيل)
src/authz/     سياسة الصلاحيات، الخزنة، الصلاحيات الجزئية، OAuth
src/exec/      محرك التنفيذ + التحقق من النتيجة + مفتاح التكرار
src/store/     SQLite معزول (tenant-scoped)، تدقيق، حدود معدل
src/server/    HTTP + صفحة موافقة بلا أطر عمل
test/          مزوّدون وهميون + 36 اختبارًا
```

التفاصيل الكاملة في [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) وتقرير التسليم في
[`docs/DELIVERY_REPORT.md`](docs/DELIVERY_REPORT.md).

## ما لا يفعله (بصدق)

- لا يخترع واجهة لموقع لا ينشر واجهة. الموقع بلا API = صفر قدرات + تفسير صريح.
- لا يدعم OpenAPI بصيغة YAML ولا GraphQL حتى الآن.
- لا يستقبل Webhooks، ولا يبني نظام A2A.
- لا يملك نظام محادثة أو بطاقات أو دفع؛ تلك تبقى في JassimAI.
