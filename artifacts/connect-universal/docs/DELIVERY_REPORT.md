# تقرير تسليم — Jassim Connect Universal

> **ملاحظة:** هذا تقرير المرحلة الأولى (v0.1، 36 اختبارًا). التقرير المرجعي الحالي هو
> [`FINAL_ACCEPTANCE_REPORT.md`](FINAL_ACCEPTANCE_REPORT.md) (v0.2.0، 85 اختبارًا، A2A/UCP/WebMCP/متصفح).
> الأرقام أدناه تصف v0.1 ولا تُقرأ كحالة نهائية.

| | |
|---|---|
| الفرع | `freebuff/jassim-connect-universal` |
| رابط الفرع | https://github.com/qurankream0987-eng/dinar-pro/tree/freebuff/jassim-connect-universal |
| أساس الفرع | `claude/jassim-connect-universal-engine` @ `ca942a87fc736a92855109c7ec8170b528a5fdbb` |
| Commit المحرك | `526b63d4a059f210936e90efdb526eac86ccfc53` |
| رأس الفرع | آخر commit على الفرع (انظر رابط الفرع) — يضم المحرك وهذا التقرير |
| مسار الحزمة | `artifacts/connect-universal/` |
| حالة الدمج | **لم يُدمج، ولم يُنشر.** القرار للمالك. |
| تاريخ التسليم | 2026-12-01 |

---

## 1. ملخص تنفيذي

بُني محرك واحد عام يبدأ من رابط: يكتشف ما ينشره المزوّد فعلاً (OpenAPI، MCP، OAuth، صفحة الموقع)،
يحوّله إلى قدرات منظّمة، يجعل المالك يختار subset منها، ثم ينفّذ فقط ما مُنح — ويتحقق من النتيجة من
مصدرها قبل أن يقول «تم».

لا يوجد في الشيفرة اسم شركة واحدة في مسار التنفيذ. الإضافة الوحيدة المسموحة لاختلاف المنصة هي
**محول بروتوكول** (OpenAPI، MCP) يُستخدم لكل مزوّد يتحدث بذلك البروتوكول.

**ما يعمل فعلاً ومُثبت باختبارات:** الاكتشاف، التصنيف الأمني للعناوين، الصلاحيات الجزئية، الموافقة
المربوطة بالوسائط، التنفيذ، التحقق بالقراءة العكسية، منع التكرار، عزل المستأجرين، اكتشاف تغيّر المخطط.
**ما لا يعمل بعد:** OpenAPI بصيغة YAML، GraphQL، Webhooks، والاختبار ضد مزوّد حقيقي على الإنترنت
(يحتاج بيانات اعتماد مالك حقيقية — غير متاح في هذه الجلسة).

---

## 2. الحدود التي التُزمت

| الحد | الحالة |
|---|---|
| عدم تعديل أعمال Claude أو Google | ✅ لم يُلمس أي ملف موجود. الـcommit إضافي بالكامل (`base_tree` + ملفات جديدة فقط). |
| عدم المساس بـ`main` | ✅ الفرع مبني على فرع Connect لا على `main`. |
| عدم النشر أو التدميج | ✅ لا push إلى فرع محمي، لا merge، لا deploy. |
| عدم قراءة الأسرار | ✅ لم تُقرأ أي قيمة سر. `CONNECT_VAULT_KEY` مُشتق محليًا للتشغيل التجريبي فقط. |
| عدم العمل خارج نطاق Connect | ✅ كل الإضافة تحت `artifacts/connect-universal/`. لا تغيير في `artifacts/api-server`. |
| عدم ادعاء اكتمال بلا دليل | ✅ كل بند أدناه مصنَّف، والقيود مذكورة صراحة في §11. |

**دليل الإضافة فقط:** الملف المُضاف الوحيد غير الجديد هو لا شيء — كل الملفات الـ41 في الـcommit
تحت `artifacts/connect-universal/`، ولم يُحذف أو يُعدَّل أي ملف قائم من الفرع الأساسي.

---

## 3. المعمارية المنفَّذة

```
رابط المالك
   │
   ▼
SafeHttpClient ── SSRF guard (تصنيف كل عنوان مُحلَّل) ── تثبيت IP + Host/SNI
   │
   ├── Website probe      (HTML/headers، بلا تنفيذ JS)
   ├── OpenAPI parser     (3.0/3.1 JSON، access من طريقة HTTP)
   ├── MCP client         (JSON-RPC 2.0، initialize → tools/list)
   └── OAuth metadata     (RFC 8414 / 9728)
   │
   ▼
DiscoveryReport  (كل نتيجة + دليل URL/وقت/بصمة + درجة ثقة + limits.unknown/refused)
   │
   ▼
Capabilities  (key, access, risk, inputSchema, scopes, cost, version, digest, verification)
   │
   ├── grants    ← المالك (DENY افتراضيًا)
   ├── secrets   ← الخزنة (AES-256-GCM، AAD = معرّف الاتصال)
   └── approvals ← المستخدم النهائي (مربوطة ببصمة الوسائط، تُستهلك مرة واحدة)
   │
   ▼
ExecutionEngine: rate-limit → grant? → freshness? → idempotency? → consent? → adapter
                 → verify (RESPONSE_SCHEMA / READ_BACK / NONE) → audit
```

النقطة الجوهرية: **الصلاحية تُفحص قبل أي اتصال شبكي.** قدرة غير ممنوحة لا تُرسل إلى المزوّد أصلاً،
وليست مجرد خطأ يُعاد من الواجهة.

---

## 4. لماذا هذا «محرك عام» وليس «تكاملًا جديدًا لكل شركة»

| السؤال | الجواب في الشيفرة |
|---|---|
| من أين تأتي معرفة المزوّد؟ | من واصف معياري (OpenAPI) أو بروتوكول معياري (MCP) — لا من جدول مُبرمج يدويًا. |
| ما الذي يختار طريقة التنفيذ؟ | `capability.operation.protocol` → محوّل. لا `switch (provider === "shopify")` في أي مكان. |
| من يحدد نوع العملية (قراءة/كتابة/تنفيذ)؟ | طريقة HTTP، ثم المسار للتمييز بين الكتابة والتنفيذ المالي. المزوّد لا يستطيع تسمية `POST` قراءة. |
| ماذا لو غيّر المزوّد وصفه؟ | بصمة العملية الكاملة تتغيّر ⇒ القدرة تصبح `STALE` ⇒ تتوقف حتى إعادة فحص وموافقة. |
| ماذا لو لم ينشر المزوّد واجهة؟ | صفر قدرات + تفسير صريح في `limits.unknown`. لا اختلاق. |

إضافة بروتوكول جديد = ملف محوّل واحد + سطر تسجيل. لا لمس للمحرك ولا للسياسة ولا للمخزن.

---

## 5. جرد ما أُعيد استخدامه من عمل Claude، وما استُبدل

قُرئت ملفات Connect القائمة (`artifacts/api-server/src/connect/*`) للفهم فقط، ولم يُنسخ منها كود.

**أُعيد استخدامه فكريًا (أعاد كتابته مستقلًا):**

| الفكرة | المصدر | كيف ظهرت هنا |
|---|---|---|
| allowlist صارم للعناوين قبل أي طلب | `network.ts` / `website-catalog.ts` | `src/net/guard.ts` — لكن بتصنيف كل عنوان مُحلَّل لا بالنطاق فقط |
| JSON مُقيَّد الحجم والعمق | `api-connector.ts` | `src/net/client.ts` + `src/discovery/schema.ts` |
| الوصول يُستنبط من طريقة HTTP | `api-connector.ts` | `src/discovery/openapi.ts` — مع قاعدة أن التمديد يرفع التصنيف فقط |
| تدفّق تأكيد قبل أي عملية مؤثرة | `tool-router.ts` | `src/authz/policy.ts` + `approvals` + صفحة الموافقة |
| تشفير الأسرار AES-GCM وعدم إعادتها | `credential-vault.ts` | `src/vault/vault.ts` — مع AAD يربط النص المشفّر بالاتصال |
| دورة حياة السر (ختم/تدوير/إبطال) | `secret-lifecycle.ts` | `src/authz/credentials.ts` |
| OAuth + PKCE وحماية state | `oauth.ts` | `src/authz/oauth.ts` — مع رفض إعادة استخدام state |

**استُبدل بالكامل ولم يُنقل:**

- كل كود يعتمد `drizzle`/`@workspace/db` أو جداول JassimAI: الحزمة معزولة وقاعدة Connect خاصة بها.
- نموذج «كتالوج ثابت واحد + allowlist مُنتقى»: هذا هو الفرق الجوهري — هنا الاكتشاف ديناميكي من المزوّد.
- منطق البطاقات/المحادثة/الدفع: يبقى في JassimAI ولا يدخل المحرك.

---

## 6. عمل Google (`antigravity/qa-campaign`) — قيد الجرد

الفرع `antigravity/qa-campaign` موجود على المستودع، لكن لم يُحدَّد بدقة أي ملف منه يخص Connect
(الاسم عام، والمحتوى لم يُقرأ في هذه الجلسة لتجنّب الخلط مع أعمال أخرى).

**لذلك:** لا يستند هذا التسليم إلى أي عمل من عمل Google، ولا يدّعي تغطيته أو استبداله. هذه **ثغرة
في الجرد** يجب أن يغلقها المالك أو Reviewer قبل أي قرار دمج، وليست ادعاء اكتمال.

---

## 7. تصنيف الوظائف

### IMPLEMENTED AND TESTED — مُنفَّذ ومُختبر بدليل

| الوحدة | الملف | الدليل |
|---|---|---|
| حارس SSRF (تصنيف IPv4/IPv6/metadata/CGNAT/ULA) | `src/net/guard.ts` | `net.test.ts` — 9 اختبارات |
| عميل HTTP آمن (تثبيت IP، إعادة تحقق redirect، حدود بايت/مهلة/نوع) | `src/net/client.ts` | `net.test.ts` |
| فحص صفحة الموقع | `src/discovery/website.ts` | `discovery.test.ts` |
| محلل OpenAPI 3.x + استنباط الوصول والمخاطر | `src/discovery/openapi.ts` | `discovery.test.ts`, `scenario.test.ts` |
| عميل MCP (initialize / tools/list / tools/call) | `src/discovery/mcp.ts` | `scenario.test.ts` (تنفيذ أداة MCP كاملة) |
| اكتشاف OAuth (RFC 8414/9728) | `src/discovery/oauth.ts` | `discovery.test.ts` |
| تنقية نص المزوّد من الحقن | `src/discovery/sanitize.ts` | `discovery.test.ts` |
| مخطّطات ومدقّق الوسائط | `src/discovery/schema.ts` | `discovery.test.ts`, `security.test.ts` |
| منسّق الاكتشاف + dedupe + trust | `src/discovery/index.ts` | `discovery.test.ts` |
| محوّلات البروتوكول | `src/adapters/index.ts` | `scenario.test.ts` |
| سياسة الصلاحيات الثلاثية | `src/authz/policy.ts` | `scenario.test.ts`, `security.test.ts` |
| الخزنة (AES-256-GCM + AAD) | `src/vault/vault.ts` | `security.test.ts` |
| دورة حياة بيانات الاعتماد | `src/authz/credentials.ts` | `security.test.ts` |
| OAuth 2.0 + PKCE (تبادل الرمز) | `src/authz/oauth.ts` | `scenario.test.ts` — تفويض كامل ثم تنفيذ |
| محرك التنفيذ + التحقق | `src/exec/engine.ts` | `scenario.test.ts`, `security.test.ts` |
| مخزن SQLite معزول بالمستأجر | `src/store/store.ts` | `security.test.ts` |
| التدقيق المُنقّى | `src/store/store.ts` | `server.test.ts`, `security.test.ts` |
| واجهة HTTP | `src/server/app.ts` | `server.test.ts` — 7 اختبارات |
| صفحة موافقة المالك (RTL، بلا أطر عمل) | `src/server/page.ts` | `server.test.ts` |
| حدود المعدل | `src/store/store.ts` | `security.test.ts` |

### IMPLEMENTED BUT NOT FULLY TESTED — مُنفَّذ، مغطّى جزئيًا فقط

| البند | ما هو مُغطّى | ما ينقص |
|---|---|---|
| إطار SSE في نقل MCP | `readRpcPayload` يتعامل مع `text/event-stream` | لا اختبار يغذّي إطار SSE فعليًا؛ المزوّد الوهمي يرد JSON |
| تجديد رمز OAuth (`refresh_token`) | مُنفَّذ في `src/authz/oauth.ts` | لا اختبار مخصص لانتهاء الرمز ثم التجديد |
| إبطال الرمز لدى المزوّد | إبطال محلي عند الإلغاء | لا استدعاء `revocation_endpoint` حقيقي |
| تسجيل عميل OAuth ديناميكيًا (DCR) | — | تسجيل العميل يدوي (مذكور كقيد) |
| استنتاج منصة الموقع | يُسجَّل `INFERRED` | لا محوّل منصة (Shopify/Woo/Salla) — والتقرير يقول ذلك صراحة |

### DESIGN ONLY — مصمّم، غير مبني

- مسار Webhooks (استقبال أحداث المزوّد).
- محوّلات المنصات المتخصصة (Shopify/Salla/Zid) فوق OpenAPI العام.
- تعدد مناطق النشر والتوزيع.

### NOT IMPLEMENTED — غير منفّذ (رفض صريح)

- OpenAPI بصيغة YAML → يُرفض ويُسجَّل في `refused`، لا يُخمَّن.
- GraphQL → رفض صريح.
- A2A بين وكلاء.
- استدعاء «حر» بلا وصف → ممنوع بالتصميم.

### BLOCKED — محجوب

| البند | السبب |
|---|---|
| اختبار ضد مزوّد حقيقي على الإنترنت | يحتاج بيانات اعتماد مالك حقيقية وموافقة صريحة؛ غير متاح في الجلسة |
| التحقق أمام مراجعة أمنية خارجية | يحتاج مراجع بشري |
| الدمج والنشر | قرار المالك، وممنوع في هذه المهمة |

---

## 8. نموذج الموافقات الثلاث (منفصلة، لا تُدمج)

| الطبقة | من يقرر | أين تُفرض على الخادم | ماذا تعني |
|---|---|---|---|
| **Grant** | مالك الموقع | `grants` + `engine.assertGranted` | هل يجوز لجاسم استدعاء هذه القدرة أصلاً؟ |
| **Credential** | النظام التقني | الخزنة + المحوّل | هل يوجد مفتاح/رمز صالح غير مُبطل؟ |
| **Consent** | المستخدم النهائي | `approvals` + `consumeApproval` | هل يجوز **هذه** العملية بهذه الوسائط الآن؟ |

قواعد مثبتة باختبارات:

- الافتراضي رفض؛ الكشف عن قدرة لا يساوي السماح بها.
- السحب يسري فورًا على الخادم (`scenario.test.ts`).
- الموافقة مربوطة ببصمة الوسائط: تغيير مبلغ أو معرّف يُبطلها (`security.test.ts`).
- الموافقة تُستهلك مرة واحدة ولهوية صاحبها فقط (`security.test.ts`).
- موافقة المالك لا تمنح جاسم صلاحية مالية نيابة عن المستخدم.

---

## 9. التهديدات المطلوبة مقابل الاختبار الذي يثبتها

| الخطر المطلوب | الاختبار | النتيجة |
|---|---|---|
| **SSRF** | `net.test.ts`: تصنيف العناوين، رفض host يُحل إلى loopback، رفض IP literal | ✅ |
| **DNS rebinding** | الاتصال بالـIP المتحقق منه مع Host/SNI — لا نافذة زمنية بين الفحص والاتصال | ✅ (بالبناء) |
| **Tool poisoning** | `discovery.test.ts`: إزالة أدوار/«ignore previous»/وسوم أدوات، `descriptionTrusted=false` دائمًا | ✅ |
| **صلاحيات جزئية** | `scenario.test.ts`: منح 8 من 9، رفض التاسعة بـ`CAPABILITY_NOT_GRANTED` | ✅ |
| **الإلغاء** | `scenario.test.ts`: revoke ⇒ `CONNECTION_REVOKED`، والسحب الفوري | ✅ |
| **عزل الشركات** | `security.test.ts`: مستأجر لا يرى/يبحث/ينفّذ اتصال غيره؛ 404 لا 403 | ✅ |
| **الفشل والتعافي** | `security.test.ts`: 500 من المزوّد = فشل، والمحاولة التالية تنجح | ✅ |
| **التحقق من النتائج** | `security.test.ts`: مزوّد يقول 201 ولا يخزّن ⇒ `EXECUTED_UNCONFIRMED`؛ وقراءة عكسية تؤكد | ✅ |
| **موقع بلا API** | `discovery.test.ts`: صفر قدرات + تفسير | ✅ |
| **API غير موثقة** | `discovery.test.ts`: واصف ناقص ⇒ رفض العمليات الناقصة مع سبب، لا تخمين | ✅ |
| **تكلفة مجهولة** | `policy.ts`: `cost.unknown` يوجب موافقة للكتابة/التنفيذ فقط، لا للقراءة | ✅ |
| **تغيّر المخطط** | `security.test.ts`: تغيّر الوصف ⇒ `STALE` ⇒ توقف التنفيذ | ✅ |

إضافة إلى ذلك: تسريب الأسرار (`security.test.ts` — لا سر يُعاد، ولا يظهر في صفوف التدقيق)،
وإعادة توجيه خارج النطاق، وحلقة إعادة توجيه، وحجم استجابة ضخم، ومزوّد بطيء (`net.test.ts`).

---

## 10. نتيجة التشغيل الفعلي

| الفحص | الأمر | النتيجة |
|---|---|---|
| الاختبارات | `bun test` | **36 pass / 0 fail** — 170 `expect()` — 5 ملفات |
| الأنواع | `bun x tsc --noEmit` | **exit 0** |
| السيناريو الكامل | `bun run scenario` | 9 قدرات (8 OpenAPI + 1 MCP)، منح 8، رفض التاسعة، تنفيذ مع قراءة عكسية `confirmed=true`، `replayed:true` بلا طلب ثانٍ، سحب ⇒ رفض، إلغاء ⇒ توقف |
| الخدمة فعليًا | `bun run start` | صعد على `127.0.0.1:8787`؛ `/api/v1/health` ⇒ 200؛ طلب بلا رمز ⇒ 401 `UNAUTHORIZED`؛ bootstrap ⇒ 201؛ `GET /connections` ⇒ `{"connections":[]}` |

**ملاحظة صدق:** لم يُقس الأداء. لا أرقام سرعة أو إنتاجية في هذا التقرير لأن لا قياس خلفها.

---

## 11. ما لا يعمل — قيود صريحة

1. **YAML غير مدعوم.** مواصفة OpenAPI بصيغة YAML تُرفض وتُسجَّل في `refused`. (JSON فقط.)
2. **GraphQL غير مدعوم.** رفض صريح، لا تخمين.
3. **لا Webhooks.** القدرات تُستدعى، لا تُستقبل أحداث.
4. **الاكتشاف محافظ:** يفحص المسارات المعلنة فقط (روابط الصفحة، `/.well-known/*`، `/openapi.json`،
   `/swagger.json`، `/mcp`، مسارات OAuth القياسية). لا زحف ولا تخمين عنيف. موقع ينشر واجهته على
   مسار غير قياسي وغير مرتبط من صفحته لن تُكتشف.
5. **لا يُنشئ واجهة غير موجودة.** إن لم ينشر المزوّد شيئًا، الناتج صفر قدرات.
6. **SSE في MCP مُنفَّذ بلا اختبار إطار حقيقي** (انظر §7).
7. **تجديد الرمز غير مُختبر اختبارًا مخصصًا.**
8. **لم يُختبر ضد مزوّد حقيقي.** كل الاختبارات على مزوّدين وهميين محليين (OpenAPI + MCP + OAuth).
   هذا يثبت المنطق لا التوافق الفعلي مع Shopify/Salla/غيرها.
9. **تسجيل عميل OAuth يدوي** — لا DCR.
10. **`.recon/`** (نسخ القراءة من عمل Claude) لم يُرفع، وهو خارج الحزمة عن قصد.

---

## 12. التكلفة والاعتماديات

**اعتماديات التشغيل: صفر.** لا مكتبة HTTP، لا إطار ويب، لا ORM، لا مكتبة تشفير خارجية —
`node:http`, `node:https`, `node:crypto`, `bun:sqlite` من المنصة.

| البند | القيمة |
|---|---|
| اعتماديات production | لا شيء |
| devDependencies | `typescript@^7.0.2`, `@types/bun@^1.4.5` |
| قاعدة البيانات | SQLite محلية (`data/connect.db`) |
| تكلفة خارجية | صفر — لا استدعاء أي خدمة مدفوعة |
| الحجم | 25 ملف مصدر + 7 ملفات اختبار ≈ 5,950 سطرًا (src + test) |
| أطر عمل في صفحة الموافقة | لا شيء (HTML/CSS مولّد من الخادم) |

---

## 13. التشغيل وإعادة التحقق (للمراجع)

```bash
cd artifacts/connect-universal
bun install
bun test              # يجب أن يطبع: 36 pass, 0 fail
bun x tsc --noEmit    # يجب أن يخرج بلا رسائل
bun run scenario      # السيناريو الكامل مطبوعًا خطوة بخطوة
```

تشغيل الخدمة:

```bash
export CONNECT_VAULT_KEY="$(openssl rand -base64 32 | tr '+/' '-_' | tr -d '=')"
export CONNECT_ADMIN_TOKEN="any-dev-token"
export CONNECT_ALLOW_BOOTSTRAP=1
bun run start         # http://127.0.0.1:8787
```

```bash
curl -s http://127.0.0.1:8787/api/v1/health
curl -s -X POST http://127.0.0.1:8787/api/v1/discover \
  -H 'x-connect-token: any-dev-token' \
  -H 'x-tenant-id: 11111111-1111-1111-1111-111111111111' \
  -H 'x-actor-id: owner' -H 'content-type: application/json' \
  -d '{"url":"https://example.com"}'
```

قائمة الملفات المضافة (41 في commit المحرك + هذا التقرير):

```
README.md · .env.example · .gitignore · bun.lock · package.json · tsconfig.json
docs/ARCHITECTURE.md · docs/DELIVERY_REPORT.md
scripts/push-branch.ts · scripts/scenario.ts
src/core/{errors,digest,logger,types}.ts
src/net/{guard,client}.ts
src/discovery/{index,website,openapi,mcp,oauth,schema,sanitize}.ts
src/adapters/index.ts
src/authz/{policy,credentials,oauth}.ts
src/vault/vault.ts
src/store/{db,store}.ts
src/exec/engine.ts
src/service/connect-service.ts
src/server/{app,page,main}.ts
test/{net,discovery,scenario,security,server}.test.ts
test/fixtures/providers.ts · test/helpers.ts
```

---

## 14. القرار المطلوب، وما لم يُفعل

**ما لم يُفعل، بصراحة:**

- لم يُدمج الفرع في أي فرع آخر.
- لم يُنشر أي شيء (لا staging، لا production).
- لم يُعدَّل أي ملف قائم في المستودع.
- لم يُقرأ أي سر، ولم يُكتب أي مفتاح في المستودع.
- لم يُختبر ضد مزوّد حقيقي (§11.8).
- لم يُقس الأداء (§10).
- جرد عمل Google لم يُكتمل (§6).

**المطلوب من المالك:**

1. مراجعة الفرع `freebuff/jassim-connect-universal` (المحرك في `526b63d4`، والتقرير في commits لاحقة على نفس الفرع).
2. إغلاق ثغرة الجرد في §6 (تحديد ملفات Connect في `antigravity/qa-campaign`).
3. قرار: هل يُدمج المحرك كحزمة مستقلة، أم يُوصَل بمضيف JassimAI أولاً؟
4. إن أُريد اختبار حقيقي: توفير مزوّد واحد ببيانات اعتماد اختبارية (sandbox) — عندها يُغلق البند §11.8.

**التوصية:** لا دمج قبل بندين — اختبار مزوّد حقيقي واحد، وإكمال جرد §6.
