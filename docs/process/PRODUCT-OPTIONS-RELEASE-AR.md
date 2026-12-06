# تقرير إصدار: خيارات المنتجات (1B / 1C / 1D)

تاريخ التقرير: 2026-12-06
النطاق: تشغيل التحقق الكامل لميزة خيارات المنتجات، إصلاح ما يمنع الإصدار، وتوثيق القيود والعوائق.

---

## 1. الفرع والـcommits

| البند | القيمة |
| --- | --- |
| الفرع العامل | `freebuff/product-options` (فرع معزول، مشتق من فرع Claude) |
| قمة الفرع قبل التحقق | `2647398b` — `feat(1d): universal option groups, Arabic and English, stale-review protection` |
| ما قبله | `c360edc4` — `feat(1c): product options managed from the unified conversation` |
| أساس 1B | `cf28c94a` — `feat(1b): product options with server-side pricing, cart/checkout re-pricing and option stages` |
| المرجع المقارن | `origin/claude/rc1-intelligence-sellbuy` — الفرع يسبقه بـ`ahead 2` قبل commit التحقق |
| commits جديدة في هذه المرحلة | commit واحد فوق `2647398b` برسالة `fix(options): close the defects the real end-to-end verification exposed` يحمل الملفات الستة وتقرير الإصدار هذا — لم يُعمَل push |

فرع Claude الأصلي لم يُعدَّل، و`dinar-v1` (عمل Connect غير المودَع) لم يُمسّ. `git fetch origin --prune` نُفِّذ للقراءة فقط.

## 2. الأساس الفعلي للمراجعة

- `origin/HEAD` (b1b20e5 «sanitized DINAR source export») **لا يحتوي** الملفين `lib/api-zod/src/product-options.ts` ولا `lib/api-server/src/lib/product-options.ts`.
- أي أن مصدر الإصدار الحالي لا يتضمّن محرك 1B أصلًا؛ الأساس الصحيح للمقارنة هو `cf28c94a` داخل هذا الفرع، لا `origin/HEAD`.
- نتيجةً لذلك: هذه الميزة لا تُقاس على «الإصدار» بل على أساس 1B داخل الفرع. من يدمجها يجب أن يأخذ `cf28c94a..HEAD` كاملًا.

## 3. الملفات المتغيّرة في هذه المرحلة

إصلاحات كود حقيقية (لم تُكيَّف الاختبارات لتقبل السلوك الخاطئ):

| الملف | العيب | الإصلاح |
| --- | --- | --- |
| `artifacts/api-server/src/ai/conversation-runtime.ts` | `executeProductOptionsTurn` كان مستوردًا من `./seller-management` فيفشل الاستيراد (ESM) | نُقل الاستيراد إلى `./option-turn` |
| `artifacts/api-server/src/ai/option-turn.ts` | إدراج صف `ai_result_sets` من داخل المسار يتصادم مع إدراجه في `routes/ai.ts` (`23505` على `ai_result_sets_pkey`) | أُزيل الإدراج؛ صار `result.query` كائن `LISTING_PREVIEW` كاملًا ويحفظه المسار داخل معاملة الدور |
| `artifacts/api-server/src/ai/option-turn.ts` | `saveOptionsPreview` لا يتحقق من ملكية المحادثة | يتحقق من `conversations.ownerUserId` ويعيد 404 لغير المالك |
| `artifacts/api-server/src/ai/option-turn.ts` | كشف النية عربي فقط | أُضيف `OPTION_WORDS_EN` + `MANAGEMENT_WORDS_EN` (اسم مجموعة + فعل إدارة) |
| `artifacts/api-server/src/ai/options-draft.ts` | «this product» / «هذا المنتج» كانا يُقرآن كعنوان منتج | `DEICTIC_TITLE`: يُستخدم سياق المحادثة بدلًا منهما |
| `artifacts/api-server/src/routes/ai.ts` | `ListingOptionsInput.safeParse(req.body.groups)` يتحقق من مصفوفة مقابل مخطط كائن ⇒ 400 دائمًا | `safeParse({ groups: ... })` |
| `artifacts/api-server/src/ai/seller-management.ts` | إعادة إنشاء المعاينة عند 409 تشمل مسار `OPTIONS` | شرط `preview.operation !== "OPTIONS"` |
| `artifacts/dinar/src/features/ai/ListingManagementPreviewCard.tsx` | لا تسمية لزر `OPTIONS` | `OPTIONS: "تأكيد الخيارات"` |

`src/lib/logger.ts` و`routes/ai.ts` (أدوات التشخيص المؤقتة) عادا إلى حالتهما الأصلية؛ `git diff` لا يُظهر أي أثر تشخيصي متبقٍ.

## 4. الاختبارات المنفَّذة

بيئة التحقق: `bun` فقط متاح (لا node/pnpm/Docker/PSQL على الجهاز). لذلك:

- تثبيت workspace: `bun install --ignore-scripts --no-save` (597 حزمة، EXIT=0)، ثم استُعيد `package.json` وحُذف `bun.lock`.
- الحزم الأصلية الناقصة على win32 ثُبِّتت بـ`--no-save`: `@esbuild/win32-x64`, `@rollup/rollup-win32-x64-msvc`, `@tailwindcss/oxide-win32-x64-msvc`, `lightningcss-win32-x64-msvc`.
- قاعدة البيانات: **PostgreSQL 16.11 حقيقي** (منصّب محمول) على `127.0.0.1:55433`، قاعدة `dinar_test_options`، **87/87 هجرة** مطبّقة، 163 جدولًا، والعمود `cart_items.selection` موجود، و`test/seed.ts` نجح.
- PGlite جُرِّب أولًا ورُفض: اتصال واحد فقط، `read ECONNRESET` عند pool>1، `portal "" cannot be run` مع `maxConnections`، وdeadlock في المعاملات المتداخلة. أي أن نتائج ما قبل هذا التاريخ على PGlite غير صالحة ولا يُعتمد عليها.

النتائج (كل ملف في عملية bun منفصلة):

| الملف | النتيجة |
| --- | --- |
| `test/product-options.test.ts` | **11 pass / 0 fail** |
| `test/product-options-conversation.test.ts` | **8 pass / 0 fail** (PO-C1…PO-C8) |
| `test/options-draft.test.ts` | **34 pass / 0 fail** |
| **الإجمالي** | **53 pass / 0 fail** |

فحوص ثابتة:

| الفحص | النتيجة |
| --- | --- |
| `bun x tsc -b` (الجذر) | 0 أخطاء |
| typecheck `artifacts/api-server` | 0 أخطاء |
| typecheck `artifacts/dinar` | 0 أخطاء (بعد 3 إصلاحات) |
| بناء `artifacts/api-server` (`bun ./build.mjs`) | EXIT 0 (`dist/index.mjs`) |
| بناء `artifacts/dinar` (`vite build`) | EXIT 0 — `dist/public/index.html` + الأصول (زمن البناء 3m47s؛ تحذير حجم chunks فقط) |

## 5. الإخفاقات

1. **تشغيل الملفات الثلاثة في عملية bun واحدة يفشل فشلًا زائفًا واحدًا**: `Cannot use a pool after calling end on the pool` — `pool.end()` في `after()` مشترك بين الملفات. ليس عيبًا في الميزة؛ كل ملف ينجح وحده. لم تُعدَّل الاختبارات لإخفائه.
2. **PGlite غير صالح** لهذا المشروع (التفاصيل أعلاه) — استُبدل بـPostgres حقيقي.
3. **تحقق المتصفح (390/1440) لم يُنفَّذ**: يحتاج `@workspace/dinar dev` عبر `pnpm` (غير مثبّت على الجهاز) **و**قاعدة بيانات حيّة للـAPI. لم يُشغَّل إطلاقًا، ولا يُدَّعى نجاحه.
4. **التحقق البصري RTL/LTR لبطاقة الخيارات لم يحدث** — لا لقطات، ولا فحص عرض فعلي.
5. **تدهور بيئة التحقق بعد التشغيل**: بعد انتهاء الجلسة أُعيد بناء Postgres المحمول لمحاولة تشغيل مسار المتصفح، فتبيّن أن برامج Postgres تُحذف من `%TEMP%` أثناء العمل (بقي `postgres.exe` وحده ثم اختفى `share/timezonesets`)، فأصبح الخادم يرد `ECONNRESET` ولا يمكن إعادة تشغيل أي اختبار يعتمد على قاعدة بيانات. النتائج في البند 4 نُفِّذت فعليًا على Postgres 16.11 حيّ قبل هذا التدهور، والكود لم يتغيّر بعدها (تحقق `git diff`)، لكن **إعادة التشغيل الآن غير ممكنة**.

## 6. المتصفح

لم يُنفَّذ. الحالة بدقة:

- سكربت المتصفح `artifacts/dinar/test/product-options-ui.mjs` موجود وجاهز (يمرّر `CHROMIUM_PATH`، ويغطي 390 و1440، ويمنع الشبكة الخارجية، ويسجّل أخطاء الصفحة والكونسول).
- العائق الأول: مساعد الخادم `browser-test-web-server.ts` يستدعي `pnpm --filter @workspace/dinar run dev`، و`pnpm` (و`node`) غير موجودين على الجهاز؛ قابل للتجاوز بتشغيل `vite dev` يدويًا وتمرير `OPT_WEB_BASE/OPT_COOKIE/OPT_CARD/OPT_IDS/OPT_RESULT` (أُعدّ shim لـ`pnpm` في مجلد مؤقت لهذا الغرض).
- العائق الثاني (القاتل): مسار المشتري يحتاج API حيًّا وقاعدة بيانات، وقاعدة Postgres المحمولة تُحذف برامجها تلقائيًا في `%TEMP%` على هذا الجهاز، فلا خادم قاعدة بيانات يبقى صالحًا.
- Chrome متاح على `/c/Program Files (x86)/Google/Chrome/Application/chrome.exe`، لكن ذلك لا يكفي دون API.
- ما يعنيه ذلك: **لا يوجد دليل بصري أو تفاعلي** على أن البطاقة تعمل عند 390/1440، ولا على اتجاه RTL/LTR. تُعدّ هذه فجوة تحقق لا نجاحًا.

## 7. حدود التسعير

- الفرق السعري `deltaMinor` **غير سالب** في المخطط (`lib/api-zod/src/product-options.ts`). محرك التسعير الحالي يرفض أي سعر خيار يجعل الإجمالي أقل من سعر الإعلان، ويعيد رسالة صريحة عندها (`difference < 0`).
- **لم يُضَف دعم فروق سالبة**، ولم يُغيَّر محرك التسعير: الطلب كان صريحًا بعدم تغيير سلوك التسعير القائم دون دليل واختبار توافق، ولم يوجد دليل على أن المحرك يسمح بها.
- الأثر على المنتج: لا «خصم مقابل إزالة مكوّن» (مثل «بدون جبنة −0.250»)؛ كل خيار إما مجاني أو يزيد. هذا قيد منتج موثّق، ومقترح مستقبلي منفصل: السماح بفرق سالب محصور في حدود سعر الإعلان مع اختبار توافق على السلة والدفع.
- حساب الإجمالي يظل على الخادم: `unitPrice` للسطر في السلة يأتي من إعادة التسعير على الخادم، لا من المتصفح.

## 8. حدود توفر التركيبات

- التوفر على مستوى **القيمة** فقط (`available: false` على قيمة خيار)، وليس على مستوى التركيبة.
- لا يمكن التعبير عن «Red + XL غير متوفر» مع بقاء «Red + M» متوفرًا. هذا قيد معروف.
- **لم يُضَف نموذج قاعدة بيانات جديد** لهذا الغرض، التزامًا بالطلب؛ أي دعم للتركيبات يحتاج تصميمًا منفصلًا (مصفوفة توفر) وليس حقلًا إضافيًا مرتجلًا.
- واجهة البيع تحترم التوفر على مستوى القيمة: القيم غير المتوفرة تظهر معطّلة ولا يمكن اختيارها (مغطّى في اختبارات الخادم؛ ولم يُتحقق منه في المتصفح).

## 9. توافق PDF Catalog

- الـcommit `a15b687` **غير موجود** في أي ref بعد `git fetch origin --prune`، ولا في `origin/HEAD`، ولا في `dinar-v1`، ولا في أي شجرة عمل.
- لا يوجد أي ملف PDF أو catalog import في `origin/HEAD` ولا في `dinar-v1`.
- النتيجة: **فحص التوافق غير ممكن**، ولم يُدَّعَ. لا يمكن التحقق من أن خيارات المنتجات لا تكسر مسار PDF Catalog لغياب المصدر المطلوب فحصه.

## 10. عوائق الإصدار

1. **تحقق المتصفح ناقص**: لا تشغيل لمسار المشتري على 390/1440، ولا فحص RTL/LTR. لا يُنصح بالإصدار قبل تشغيله على جهاز تتوفر فيه `node`/`pnpm` وقاعدة PostgreSQL مستقرة (وليست في `%TEMP%` الذي يُنظَّف).
2. **توافق PDF Catalog غير مُتحقَّق** لغياب `a15b687`.
3. **الميزة مطفأة في الإنتاج**: `DINAR_PRODUCT_OPTIONS` غير مفعّل؛ تفعيلها قرار إصدار منفصل.
4. **الهجرة `0086`** طُبِّقت على قاعدة اختبار مؤقتة فقط، ولم تُطبَّق على أي بيئة حقيقية.
5. **لا push ولا merge ولا deploy** — لم يُنفَّذ أي منها، بانتظار موافقة صريحة.
6. القيود المنتجية المؤثقة (فروق سالبة ممنوعة، لا توفر على مستوى التركيبة) تحتاج قرار مالك المنتج قبل الإصدار، لا إصلاحًا تقنيًا.
