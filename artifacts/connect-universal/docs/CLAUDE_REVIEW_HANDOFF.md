# تسليم المراجعة إلى Claude

**الفرع:** `freebuff/jassim-connect-universal` · **الحزمة:** `artifacts/connect-universal/`
**الحالة:** جاهز للمراجعة المستقلة — **لم يُدمج، لم يُنشر، ولم يُعتمد**.

## 1. ما وُجد قبل هذه الجولة

| البند | الحالة |
|---|---|
| Commit المحرك السابق | `2137a4682ec2c29e528744ef576fe1f7b4e95e89` |
| Commit الوثائق السابق | `b22f69b3636273ead235bb7b6b87c58feaca02d4` |
| الحزمة | 78 ملفًا، 85 اختبارًا (اكتشاف/تنفيذ/OAuth/بروتوكولات) |
| Connect Core القائم | `artifacts/api-server/src/connect/*` — 35 ملفًا، غير معدَّل |
| `artifacts/api-server` كله | **لم يُلمس** |

## 2. ما أُعيد استخدامه

- `net/guard.ts`, `net/client.ts` — SSRF، تثبيت IP، حدود.
- `vault/vault.ts`, `authz/*` — تشفير، منح، موافقات، OAuth.
- `exec/engine.ts` — المسار الوحيد للتنفيذ الخارجي.
- `runtime/tool-runtime.ts` — search/load/invoke وميزانية الرموز.
- `store/db.ts`, `store/store.ts` — SQLite معزول وترحيل.
- `core/errors.ts` (أُضيفت أكواد تجارية فقط).

## 3. التداخل مع Connect Core القائم — قرار مطلوب

| Core القائم | الحزمة | التداخل | التوصية |
|---|---|---|---|
| `binding.ts` (`CONNECT_CAPABILITIES`, `decideToolUse`, دورة حياة) | `registry/state.ts`, `commerce/catalog.ts` | **نموذجان للقدرات** | Claude يقرر أيّهما مرجعي؛ لا يمكن دمجهما تلقائيًا |
| `provider-registry.ts` | `discovery/*` | تسجيل مزوّدين مقابل اكتشاف ديناميكي | إبقاء الاكتشاف، وربط المزوّدين كبيانات |
| `tool-router.ts` / `tool-cards.ts` | `runtime/*`, `commerce/cards.ts` | توجيه أدوات وبطاقات | بطاقة المنتج هنا أوسع؛ تحتاج قرار توحيد |
| `credential-vault.ts` / `secret-lifecycle.ts` | `vault/*`, `authz/credentials.ts` | تشفير ودورة حياة | ازدواج مقصود للعزل؛ يُوحَّد عند الدمج |
| `oauth.ts` | `authz/oauth.ts` | OAuth + PKCE | الحزمة تضيف CIMD/DCR/إبطال |
| `catalog-*.ts`, `website-catalog.ts` | `commerce/product.ts`, `discovery/openapi.ts` | كتالوج ومنتجات | Core يخص التاجر؛ الحزمة قانونية |
| `routes/connect.ts` | `server/app.ts`, `server/commerce-routes.ts` | HTTP | عقدان مختلفان؛ يحتاج جسرًا |
| `api-connector.ts` | `adapters/*` | تنفيذ REST | الحزمة أعمّ، Core أخصّ |
| `lib/commerce.ts`, `ai/commerce-turn.ts` | `commerce/*` | تجارة ومحادثة | **لا يُستبدل**؛ يجب أن يستهلك عقد البطاقة |

**الخلاصة الصادقة:** الحزمة **ليست** النسخة الرسمية لـConnect Core، ولا تدّعي أنها بديل جاهز للدمج. هي محرك قانوني معزول يثبت العقود. التكامل الحقيقي يحتاج قرار Claude حول مصدر الحقيقة للقدرات والبطاقات، ثم جسرًا في `api-server` — لم يُبنَ لأنه يمس كودًا خارج نطاق التفويض.

## 4. ما أُضيف في هذه الجولة

`src/commerce/`: `types`, `catalog`, `product`, `merchant`, `cards`, `cart`, `checkout`, `orders`, `store`, `adapters`, `engine`.
`src/server/commerce-routes.ts` (17 مسارًا)، جداول `commerce_*` سبعة، `scripts/commerce-acceptance.ts`، 6 ملفات اختبار (48 اختبارًا)، 16 وثيقة.

## 5. ملفات يجب أن يقرأها Claude

1. `src/commerce/catalog.ts` — الكتالوج القانوني وقاعدة عدم التوسّع.
2. `src/commerce/product.ts` + `types.ts` — عقد المنتج والسعر.
3. `src/commerce/cards.ts` — تقييد الإجراءات وثبات الهوية.
4. `src/commerce/cart.ts` — فصل التجّار والعملات.
5. `src/commerce/checkout.ts` — آلة الحالات وحد الدفع.
6. `src/commerce/orders.ts` — قاعدة التأكيد.
7. `src/commerce/merchant.ts` — الشعار والنطاق.
8. `src/commerce/engine.ts` + `src/server/commerce-routes.ts` — التجميع والعقد.
9. `src/store/db.ts` (الجداول الجديدة) — الترحيل.
10. `test/commerce-*.test.ts` — الأدلة.
11. `docs/CHECKOUT_ORCHESTRATION_CONTRACT.md`, `SECURITY_REVIEW.md`, `REAL_VS_SIMULATED_CAPABILITY_MATRIX.md`.
12. للمقارنة: `artifacts/api-server/src/connect/{binding,tool-cards,tool-router,credential-vault}.ts`.

## 6. عقود تحتاج موافقة

| # | العقد | القرار |
|---|---|---|
| C1 | الكتالوج القانوني (33 معرّفًا) مصدرًا للقدرات | اعتماد أو دمج مع `CONNECT_CAPABILITIES` |
| C2 | الحالة مشتقة لا مخزَّنة | اعتماد |
| C3 | بطاقة المنتج بأنواعها الخمسة | اعتماد؛ أساس عمل Google |
| C4 | سلة موحّدة بسلات فرعية | اعتماد |
| C5 | آلة حالات الدفع والمراجعة الحتمية | اعتماد |
| C6 | `confirmed` يتطلب دليل مزوّد | اعتماد |
| C7 | الشعار من نطاق موثّق فقط | اعتماد |
| C8 | الدفع معطّل | تأكيد أنه قرار مالك |

## 7. نتائج أمنية

راجع `SECURITY_REVIEW.md`: 30 تهديدًا، كلها باختبار حيث يوجد سطح. ست ملاحظات أُصلحت أثناء البناء (F1–F6). المخاطر المتبقية: WebMCP غير قابل للإثبات، tool poisoning لغوي، تحقق شكلي، لا webhooks، الدفع غير منفّذ.

لا أزعم مراجعة خارجية. هذه مراجعة ذاتية موثّقة.

## 8. ما يحتاج المالك

| البند | لماذا |
|---|---|
| Shopify Partner app + Storefront token | تجربة حقيقية |
| Salla partner app | تجربة حقيقية |
| UCP merchant + checkout endpoint | تجربة حقيقية |
| Chrome 155+ | WebMCP |
| تسجيل الدفع/PSP | مؤجَّل بقرار المالك |

## 9. مسار Google البصري لاحقًا

بعد اعتماد Claude:

1. تستخدم Google `GET /api/v1/commerce/products` و`.../cart` و`.../checkout/:id/review` كما هي.
2. تبني مكوّنات العرض من `ProductCard` دون تغيير `enabled` أو الأسعار أو الهوية.
3. أي إجراء جديد يبدأ كقدرة في الكتالوج ثم يظهر في البطاقة؛ لا زر واجهة أولًا.
4. RTL، الاستجابة، إمكانية الوصول، والحركة في طبقة العرض فقط.
5. لا تتصل Google بأي مزوّد دفع.

## 10. الحكم المطلوب

التصنيف الحالي: **READY WITH BLOCKERS** (حجب المزوّد الحقيقي وChrome وقرار توحيد Core). ليس `APPROVED` ولا `VERIFIED-CLOSED`؛ المراجعة المستقلة لم تحدث.
