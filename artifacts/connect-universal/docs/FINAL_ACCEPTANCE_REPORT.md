# تقرير القبول النهائي — Jassim Connect Universal v0.2.0

> **لاحق:** v0.3.0 أضافت محرك التجارة (منتجات، سلة، تنسيق دفع، طلبات، بطاقات، محوّلات).
> الأحدث في [`ACCEPTANCE_TEST_REPORT.md`](ACCEPTANCE_TEST_REPORT.md) و[`CLAUDE_REVIEW_HANDOFF.md`](CLAUDE_REVIEW_HANDOFF.md).
> الأرقام أدناه تصف v0.2 (85 اختبارًا) ولا تُقرأ كحالة نهائية.

**الفرع:** `freebuff/jassim-connect-universal` (فرع مستقل، لا دمج، لا نشر)
**الأساس:** `claude/jassim-connect-universal-engine` @ `ca942a87fc736a92855109c7ec8170b528a5fdbb`
**commit المحرك:** `2137a4682ec2c29e528744ef576fe1f7b4e95e89` (69 ملفًا، كلها `added` تحت `artifacts/connect-universal/`)
**commit الوثائق:** commit لاحق على نفس الفرع (هذا الملف جزء منه)
**التصنيفات المستخدمة:** `IMPLEMENTED AND TESTED` / `IMPLEMENTED BUT NOT FULLY TESTED` / `DESIGN ONLY` / `NOT IMPLEMENTED` / `BLOCKED`

---

## 1. الملخص التنفيذي والحكم

المطلوب كان محرك اتصال عام واحد يبدأ من **رابط موقع**، يكتشف ما يعلنه الموقع، يفاوض التفويض، يبني سجل قدرات، ينفّذ قراءة متحقَّقة، ويسجّل كل خطوة — لا موصلًا لكل شركة. هذا ما تم بناؤه فعلًا: 37 ملف مصدر TypeScript، 6 سكربتات، 17 ملف اختبار، نحو 11,200 سطر، **صفر اعتماديات production**، و85 اختبارًا ناجحًا.

الحكم الصادق: **الطبقة المحلية مُنفَّذة ومُختبرة بالكامل** (اكتشاف، تفويض، سجل، تنفيذ، تدقيق، حالة قدرة، SSRF، عزل مستأجرين، إلغاء، تحقق نتائج، أداء). **التكامل مع مزوّد حقيقي واحد لم يُختبر** لأنه يحتاج بيانات اعتماد المالك — وهذا مصنَّف `BLOCKED` لا مُدَّعى. **WebMCP وأتمتة المتصفح** يعملان عبر عقد جسر مُختبر بطرفية وهمية، لكن لم يُشغَّلا على Chrome 155+ حقيقي ولا على صفحة تاجر حقيقية: `IMPLEMENTED BUT NOT FULLY TESTED`.

لا ادعاء بأن أي موقع بلا واجهة قابلة للاستخدام أصبح قابلًا للربط: المواقع التي لا تُعلن شيئًا ولا تملك جلسة متصفح تُصنَّف صراحة `NOT CONNECTABLE`، ولا يُختلق مسار.

## 2. ما نُفِّذ وما لم يُنفَّذ — التصنيف الإلزامي

| # | القدرة | التصنيف | الدليل |
|---|---|---|---|
| 1 | اكتشاف OpenAPI 3.x (JSON/YAML? لا — JSON فقط) | `IMPLEMENTED AND TESTED` | `test/discovery.test.ts`، خادم محلي حقيقي |
| 2 | اكتشاف MCP عبر `initialize` + `tools/list` + تفاوض إصدار + `listChanged` | `IMPLEMENTED AND TESTED` | `test/mcp.test.ts`، `test/universal.test.ts` |
| 3 | اكتشاف A2A من `agent-card.json` / `agent.json` | `IMPLEMENTED AND TESTED` | `test/universal.test.ts` (fixture محلي) |
| 4 | تنفيذ مهمة A2A عبر `message/send` وقراءة `tasks/get` | `IMPLEMENTED AND TESTED` | نفس الملف |
| 5 | إلغاء مهمة A2A عبر `tasks/cancel` | `IMPLEMENTED AND TESTED` | `POST /connections/:id/a2a/tasks/:taskId/cancel` |
| 6 | بث A2A (`message/stream`) وإشعارات push | `NOT IMPLEMENTED` | لا مسار SSE للمهام |
| 7 | قراءة ملف UCP من `/.well-known/ucp` وتحويل نقل مُعلَن إلى أداة | `IMPLEMENTED AND TESTED` | `test/universal.test.ts` |
| 8 | تنفيذ الدفع عبر UCP / معالجات الدفع | `NOT IMPLEMENTED` (مقصود) | `paymentHandlers` تُسجَّل ولا تُنفَّذ |
| 9 | WebMCP: قراءة `navigator.modelContext` عبر جسر | `IMPLEMENTED BUT NOT FULLY TESTED` | `test/browser.test.ts` بجسر وهمي |
| 10 | WebMCP على Chrome 155+ حقيقي | `BLOCKED` | يحتاج متصفح المالك وجلسة |
| 11 | أتمتة متصفح قرائية (fallback) مع رصد CAPTCHA/MFA/تسجيل دخول | `IMPLEMENTED BUT NOT FULLY TESTED` | جسر وهمي بحالات shop/login/captcha/empty |
| 12 | أتمتة متصفح كاتبة أو شراء | `NOT IMPLEMENTED` | مرفوض تصميمًا في هذه المرحلة |
| 13 | OAuth 2.1 + PKCE + CIMD + DCR + إبطال لدى المزوّد + انتهاء صلاحية | `IMPLEMENTED AND TESTED` | `test/oauth.test.ts`، `test/oauth-advanced.test.ts` |
| 14 | تجديد توكن ضد مزوّد حقيقي | `IMPLEMENTED BUT NOT FULLY TESTED` | مسار الكود موجود؛ لا مزوّد حقيقي |
| 15 | سجل قدرات بحالات مشتقة (UNVERIFIED/HEALTHY/DEGRADED/STALE/REVOKED/EXPIRED) | `IMPLEMENTED AND TESTED` | `test/registry.test.ts` |
| 16 | بحث متدرج + cursor بإصدار سجل + تحميل أداة واحدة + ميزانية رموز | `IMPLEMENTED AND TESTED` | `test/runtime.test.ts`، `test/performance.test.ts` |
| 17 | SSRF: عناوين داخلية، DNS rebinding، redirects، حجم، مهلة | `IMPLEMENTED AND TESTED` | `test/hardening.test.ts`، `test/security.test.ts` |
| 18 | Tool poisoning: تعقيم الأوصاف، رفض إرشادات مخفية، حدود طول | `IMPLEMENTED AND TESTED` | `test/hardening.test.ts` |
| 19 | عزل مستأجرين على كل مسار مخزَّن | `IMPLEMENTED AND TESTED` | `test/hardening.test.ts`، `test/server.test.ts` |
| 20 | ثلاث موافقات منفصلة (مالك/تقني/مستخدم) والافتراضي رفض | `IMPLEMENTED AND TESTED` | `test/security.test.ts`، `test/e2e.test.ts` |
| 21 | GraphQL، Webhooks، YAML، SOAP | `NOT IMPLEMENTED` | خارج النطاق المعلن |
| 22 | بحث دلالي/embeddings | `NOT IMPLEMENTED` | البحث نصي مصنَّف حتمي |
| 23 | واجهة مستخدم للمالك | `DESIGN ONLY` | صفحة الموافقة فقط |
| 24 | مزوّد حقيقي (Shopify/Salla/Zid/Google…) | `BLOCKED` | يحتاج حسابًا وموافقة المالك |

## 3. المعمارية والحدود

```
URL → discovery/ (openapi, mcp, a2a, ucp, webmcp, browser)
    → authz/ (policy, grants, approvals, oauth)
    → registry/ (state derivation, cache, search)
    → exec/ (verification, result validation, audit)
    → runtime/ (search → load → invoke → cancel)
    → server/ (HTTP API + consent page)
```

- **الوصول يبدأ من URL**، وإدخال الرابط لا يمنح شيئًا: كل قدرة تبدأ `UNVERIFIED` وغير قابلة للتنفيذ حتى تُمنح وتُختبر.
- **الحالة مشتقة لا مخزَّنة كسلطة**: `capabilityState = f(grant, verification, test age, connection health, oauth expiry)`. لا يمكن «ترقية» حالة بكتابة في قاعدة البيانات.
- **الصلاحيات على الخادم**: كل مسار يمر بـ`requireTenant` ثم `requireConnection` ثم `assertExecutionAllowed`. لا شيء يُفرض في العميل.
- **حدود صريحة**: لا دفع، لا كتابة عبر المتصفح، لا تجاوز CAPTCHA/MFA، لا قراءة أسرار، لا اتصال بشبكة داخلية.

## 4. الأمان

| الخطر | المعالجة | الاختبار | المتبقي |
|---|---|---|---|
| SSRF مباشر | رفض loopback/private/link-local/metadata قبل الاتصال وبعده (DNS rebinding) | `hardening.test.ts` | وكيل HTTP خارجي غير مدعوم |
| SSRF عبر redirect | كل قفزة تُفحص، والحد 3، والرفض 3xx إلى خاص | `security.test.ts` | — |
| استنزاف موارد | حد 2MB، مهلة 10s، حد 64KB لنتيجة الأداة | `net/client.ts` | — |
| Tool poisoning | شطب أنماط التعليمات، رفض الوصف المشبوه، حدود طول، لا ثقة بعنوان/وصف كأوامر | `hardening.test.ts` | هجمات لغوية دقيقة تحتاج مراجعة بشرية |
| خلط مستأجرين | كل استعلام WHERE tenant_id، ولا معرّف من العميل | `server.test.ts` | — |
| تجاوز موافقة | الموافقة مرتبطة بـ(قدرة، وسائط hash)، أحادية الاستخدام، TTL | `e2e.test.ts` | — |
| تسريب توكن | vault مشفّر، لا تسجيل للأسرار، فحص `secrets` | `scan-secrets.ts` → 0 | — |
| إعادة تشغيل | idempotency key على التنفيذ | `e2e.test.ts` | — |

## 5. دورة حياة القدرة والتحقق

- **UNVERIFIED**: مكتشفة، بلا اختبار ناجح.
- **HEALTHY**: منح + اختبار ناجح خلال 24 ساعة + اتصال سليم + OAuth صالح.
- **DEGRADED**: انتهت صلاحية الاختبار (>24 ساعة) أو فشل جزئي → **قراءة فقط**.
- **STALE**: تغيّر digest للمخطط/الأداة → **حجب كامل حتى القراءة**، ويُعاد الاكتشاف.
- **EXPIRED / REVOKED**: انتهاء OAuth أو سحب المنح.

`assertExecutionAllowed` يرمي `CAPABILITY_STALE` / `CAPABILITY_NOT_VERIFIED` / `AUTH_EXPIRED` قبل أي شبكة. اختبار `registry.test.ts` يثبت كل انتقال، ويثبت أن STALE يحجب حتى `read`، وأن DEGRADED يسمح بالقراءة فقط.

## 6. OAuth والتكاملات

الترتيب: **CIMD** (Client ID Metadata Document) أولًا لأن العميل لا يحتاج تسجيلًا مسبقًا، ثم **DCR** إن أعلن المزوّد `registration_endpoint`، وإلا خطأ صريح `registrationRequired` مع إجراء مالك مطلوب. PKCE S256 إلزامي، `state` مُتحقَّق، `iss` يُفحص، إبطال لدى المزوّد عند الفصل (`RFC 7009`)، واحترام `expires_in`. لا `client_secret` ولا تضمين أسرار في العميل. اختبارات `oauth-advanced.test.ts` تغطي CIMD وDCR والانتهاء والإبطال وفشل التسجيل.

**غير مغطى:** مزوّد حقيقي يفرض مراجعة تطبيق (Shopify/Salla/Google) — `BLOCKED`، وجدول التدخل يشرح الخطوة.

## 7. WebMCP وأتمتة المتصفح

- WebMCP: تُقرأ الأدوات من `navigator.modelContext` عبر `WebMcpBridge`، وتُصنَّف `EXECUTE` إلا إذا اجتمع `readOnlyHint` **واسم قرائي** — لأن JavaScript الصفحة غير موثوق وقد يكذب الوسم.
- المتصفح: خطوات مسجَّلة `navigate/click/type/read`، مع رصد `LOGIN_REQUIRED` و`CAPTCHA` و`MFA` كعوائق **تُعاد للمستخدم** لا تُتجاوز.
- كلاهما خلف عقد واحد (`src/browser/contracts.ts`) فلا يعتمد النواة على متصفح بعينه.
- الحالة: `IMPLEMENTED BUT NOT FULLY TESTED` (طرفية وهمية فقط)، وChrome الحقيقي `BLOCKED`.

## 8. MCP / A2A / UCP

- **MCP**: `initialize` بتفاوض إصدار، `tools/list` مع `nextCursor`، `tools/call`، وقراءة `notifications/tools/list_changed` لتحديث السجل. البث SSE غير مدعوم (`NOT IMPLEMENTED`).
- **A2A**: بطاقة الوكيل، `message/send`، متابعة `tasks/get` عند `input-required`، وإلغاء `tasks/cancel` بمعرّف المهمة. النتيجة `EXECUTED_UNCONFIRMED` لأن `taskId` ليس معرّف مورد قابلًا للقراءة العكسية في كل وكيل.
- **UCP**: يُقرأ كملف تعريف؛ لا تُحوَّل القدرة إلى أداة إلا إذا كان نقلها قابلًا للتنفيذ، ومخطط REST يُقرأ **من نفس الأصل فقط**، والدفع يُسجَّل ولا يُنفَّذ.

## 9. الأتمتة والوكلاء (Tool Runtime)

عقد `search → load → invoke → cancel → stats` مع ميزانية رموز (1200 افتراضيًا)، حالة تحميل لكل جلسة، وcursor يحمل رقم إصدار السجل فلا يعيد نتائج قديمة بعد إعادة اكتشاف. هذا هو الفرق بين «سجل 255 ألف رمز» و«67 رمزًا لتحميل أداة واحدة» — انظر `PERFORMANCE.md`.

## 10. التخزين والترحيل والتوافق

أُضيف عمودان فقط: `capabilities.protocol` و`capabilities.meta_json`، بترحيل إضافي محروس (`PRAGMA table_info` قبل `ALTER`). لا حذف، لا إعادة تسمية، لا تغيير نوع. الكود القديم يستمر في العمل (القيم الافتراضية `OPENAPI` و`null`). التفاصيل في `MIGRATIONS.md`.

## 11. الأداء والتكلفة

| القياس | p50 | p95 | المنهج |
|---|---|---|---|
| اكتشاف كامل لموقع | 132.99 ms | 392.89 ms | 5 دورات، خادم محلي |
| بحث في 1000 قدرة | 1.17 ms | 4.58 ms | 200 استدعاء |
| 20 استدعاءً متزامنًا | 265.98 ms إجمالًا (13.3 ms/استدعاء) | — | نفس العملية |
| رموز السجل الكامل | 255,258 | — | مقابل 67 لتحميل أداة |

التكلفة التشغيلية: **صفر** خدمات مدفوعة، صفر اعتماديات production. التفصيل في `DEPENDENCIES.md` و`PERFORMANCE.md`.

## 12. الاختبارات والأدلة

```
bun test                     85 pass / 0 fail / 439 expect / 13 ملف
bun x tsc --noEmit           0 أخطاء
bun run lint                 0 مخالفة (60 ملفًا، 7 قواعد)
bun run secrets              0 نتيجة (66 ملفًا)
bun run acceptance           6 أنماط مصنَّفة
bun run bench --write        كتب docs/performance.json
```

الأدلة التفصيلية لكل اختبار إلزامي في `ACCEPTANCE_EVIDENCE.md`.

## 13. القيود والمخاطر المتبقية

1. لا مزوّد حقيقي مُختبر (`BLOCKED`) — أي ادعاء بخلاف ذلك غير صحيح.
2. WebMCP/Chrome غير مُختبرين على متصفح حقيقي (`BLOCKED`).
3. أتمتة المتصفح قرائية فقط؛ الكتابة/الشراء `NOT IMPLEMENTED`.
4. A2A بلا بث؛ MCP بلا SSE؛ لا webhooks؛ لا GraphQL/YAML (`NOT IMPLEMENTED`).
5. الإلغاء يقطع الاتصال ويُبلّغ المزوّد حيث يدعم ذلك؛ لا ضمان لإيقاف أثر جانبي بدأ فعلًا.
6. كاش السجل داخل العملية؛ تعدد العمليات يحتاج آلية إبطال مشتركة (مؤجَّل).
7. تحقق النتائج شكلي (مخطط/حقول) لا دلالي؛ لا يثبت صحة المعنى التجاري.

## 14. جدول تدخل المالك المطلوب

| # | السبب | الإجراء | هل يمكن أتمتته؟ |
|---|---|---|---|
| 1 | أي مزوّد يفرض تسجيل تطبيق | إنشاء تطبيق OAuth واحد ووضع `client_id` وredirect URI | لا — يحتاج حساب المالك |
| 2 | Google UCP / Google Pay | تسجيل التاجر/الوكيل لدى Google وربط PSP | لا |
| 3 | Chrome 155+ WebMCP | تشغيل Chrome تجريبي وجلسة مستخدم | لا — متصفح المالك |
| 4 | موقع بلا API | تسجيل دخول بشري مرة واحدة؛ CAPTCHA/MFA لا تُتجاوز | لا |
| 5 | مفاتيح API لتاجر | وضعها في vault المشفّر | جزئيًا (تخزين آمن فقط) |

التفصيل الكامل مع الروابط الرسمية في `OWNER_INTERVENTION_REPORT.md`.

## 15. التشغيل وإعادة الإنتاج

```bash
cd jassim-connect-universal
bun install
bun run verify            # tsc + lint + secrets + test
bun run scenario          # سيناريو محلي كامل
bun run acceptance        # تصنيف أنماط المواقع
CONNECT_ALLOW_DEV_VAULT=1 CONNECT_ADMIN_TOKEN=dev-admin-token \
CONNECT_ALLOW_BOOTSTRAP=1 PORT=8788 bun run start
```

فحص حي أُجري على `127.0.0.1:8788`: `/api/v1/health` → 200، `/tools/search` و`/tools/stats` → 200 بمحتوى صحيح، وبدون رمز → 401، وبوابة bootstrap تمنع مستأجرًا ثانيًا. الخادم أُوقف بعد الفحص.

**الحالة النهائية:** الفرع مستقل، بلا دمج، بلا نشر، بلا تعديل على `main` أو فروع Claude/Google أو Production.
