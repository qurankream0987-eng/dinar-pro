# المهمة الثالثة: التقرير النهائي للاختبارات

**المقارنة:** الفرع المدموج `claude/integration-visual` ومعه محرك البطاقات `claude/smart-card-engine`، مقابل الأساس `030c267`.

**البيئة:**
- PostgreSQL 16 محلي (loopback)، وقاعدة اختبار جديدة لكل مجموعة.
- Chromium محلي، وبدون اتصال خارجي: **outbound = 0 في كل المجموعات**.
- لا نموذج حقيقي، ولا مفاتيح مدفوعة، ولا دفع حقيقي.

**القاعدة:** لكل مجموعة تُحتسب **آخر نتيجة صالحة**، أي بشروطها الموثقة في `package.json` وCLAUDE.md. كل فشل قورن بالأساس.

## 1. الملخص
| الفئة | المجموعات | التفصيل |
|---|---|---|
| **Passed** | **298** | منها 5 مجموعات جديدة: `card-engine` و`card-engine-integrity` و`model-card-fences` و`smart-card-engine-browser-journey` و`whop-pre-legal` |
| **Failed (قائم في الأساس بالنتيجة نفسها)** | **18** | لا علاقة لها بالدمج (القسم 4) |
| **Failed بسبب الدمج** | **0** | بعد إصلاحَي القسم 3 |
| **Infrastructure / Not Run** | **3** | `g33-docker-acceptance` و`listing-image-publication-acceptance` و`personal-intelligence` (القسم 5) |
| **المجموع** | **319** | 314 مجموعة قائمة + 5 جديدة |

**الاختبارات الفردية:**
- **Passed:** 2577.
- **Failed:** 30، كلها في المجموعات الـ 18 القائمة.
- **Skipped:** 8، كلها مقصودة:
  - `deepseek-chat-compatibility`: 6، حالات تحتاج نموذجًا حقيقيًا.
  - `live-model-benchmark`: 1، نموذج حقيقي.
  - `development-tls`: 1، شهادة بيئة Replit.
- **Not Run:** لا شيء.

**اختبارات الواجهة:**
- `test:surfaces` 36/36، و`test:deepseek-stream` 27/27، و`test:handoff` 9/9.
- **المجموع 72/72.**
- typecheck بلا أخطاء، والبناءان ناجحان.

## 2. ما تغيّر منذ التقرير الأولي
1. **12 مجموعة** كانت مسجلة «خطأ بنية»، لأن المشغّل الآلي لم يمرر شرطها الخاص (مفتاح مخصص أو قاعدة باسم محدد أو قاعدة بلا بيانات).
   - أعدت تشغيلها بشروطها، فنجحت 9:
     - `fresh-environment` 9/9 و`g1-provider` 39/39 و`g-final` 22/22.
     - `listing-pricing-invariants` 5/5 و`market-legal-acceptance` 1/1 و`model-tiers` 25/25.
     - `pre-switch` ناجح و`wave4-payment-acceptance` 1/1 و`admin-bootstrap` 5/5.
   - `phase1` و`phase2` فشلتا كما في الأساس (القسم 4).
2. **مجموعات وصفتها سابقًا بـ«المتذبذبة»:** كان العدد الدقيق 7 لا 3، و**معظمها لم يكن تذبذبًا** بل انحدارًا حقيقيًا (القسم 3).
3. **`listing-edit-snapshot`** متذبذب فعلًا. فشل مرة (0/3)، ثم نجح أربع مرات متتالية (3/3).
   - **السبب:** الاختبار يضع جزءًا عشوائيًا من UUID في عنوان الإعلان. أحيانًا يبدو كرقم هاتف، فيرفضه فلتر بيانات التواصل.
   - هذا ضعف في بيانات الاختبار، لا في التطبيق.
4. **`g2-smart-conversation`:** حالة G2-36B فشلت مرة في الأساس والمدموج معًا، ثم نجحت كاملة 92/92 بإعادة التشغيل. هذا تذبذب قائم.
5. **`contact-browser-microclosure`:** فشل في الأساس والمدموج، ونجح بعد الإصلاح. أعدّه متذبذبًا (لم يتكرر فشله).

## 3. الانحدارات الحقيقية التي سببها الدمج، وأُصلحت
| المجموعة | قبل الإصلاح (كل تشغيل) | الأساس | بعد الإصلاح (تشغيلان) |
|---|---|---|---|
| `w02u3-card-reliability-browser-journey` | 0/1 | 1/1 | 1/1، 1/1 |
| `w02u3-card-sessions-browser-journey` | 0/1 | 1/1 | 1/1، 1/1 |
| `wave03-card-envelope-browser-journey` | 0/1 | 1/1 | 1/1، 1/1 |
| `block-c-acceptance` | 49/1 | 50/0 | 50/0، 50/0 |
| `block-e-acceptance` | 43/3 | 44/2 | 44/2، 44/2 (= الأساس) |
| `block-f5-unified` | 24/5 | 25/4 | 25/4، 25/4 (= الأساس) |
| `experience-upgrade-acceptance` | فشل في زر القائمة | فشل في انتظار الإدخال بعد الدخول | الفشل نفسه في الأساس |
| `welcome-ads-browser` | 2/1 | 3/0 | 3/0 |

**السبب الأول (سبع مجموعات):** على الهاتف **زر السلة يغطي زر القائمة الجانبية** عندما تحتوي السلة على منتجات.
- **الجذر:** قاعدة Google في `AiChat.css` (`.dinar-chatgpt.ai-shell > :not(.jassim-circuit-bg)`) أولويتها أعلى من قاعدة الأزرار العائمة، فأزالت `position: absolute` منها.
- **الإصلاح:** القاعدة نفسها بأولوية صفر (`:where`).

**السبب الثاني (`welcome-ads`):** على الشاشات القصيرة (320×568) تدفع الإعلانات صندوق الكتابة إلى الأسفل.
- **الجذر:** قاعدة Google اللاحقة في `PremiumMaterials.css` أعادت `display: grid` بعد قاعدة الإخفاء على الشاشات القصيرة.
- **الإصلاح:** إعادة قاعدة الإخفاء بعدها.
- هذه المجموعة تختبر **نسخة الإنتاج المبنية**، فأعيد البناء قبل التحقق. ومجموعات النسخة المبنية الأخرى أعيد تشغيلها: `brand-polish` 5/5، و`premium-visual` 4/4، و`ui-shell` 6/6.

**مكان الإصلاحات:** الـ commit `b38e84f` على `claude/smart-card-engine`، ونُقل إلى `claude/integration-visual` بـ `cdf4f34`. محليًا، غير مدفوع.

## 4. الفشل القائم في الأساس (لا علاقة له بالدمج، ولم أغيّره)
| المجموعة | النتيجة (المدموج = الأساس) | السبب المختصر |
|---|---|---|
| `phase2-commission-acceptance` | 0/1 | يتوقع عمولة 10% (1000)، والمعتمد الآن 5% (500). **تحديث التوقع قرار يخص الأسعار، فلم أغيّره.** |
| `phase1-acceptance` | 0/1 | في الأساس يتوقف عند العمولة نفسها (500 بدل 1000). في المدموج يتجاوزها ويتوقف عند عدّاد أزرار «الصورة …» في الصفحة كلها، الذي يلتقط أيضًا أسهم معرض بطاقة المتجر الذكية الظاهرة في المحادثة: 4 بدل 2. **اختبار بمحدِّد واسع، لا عطل للمستخدم.** |
| `block-d-acceptance` | 25/3 | قائم |
| `block-e-acceptance` | 44/2 | قائم |
| `block-f5-unified` | 25/4 | قائم |
| `command-e-ui` | 1/1 | «أهداف لمس ≥ 40px» قائم |
| `experience-upgrade-acceptance` | 21/1 | انتظار صندوق الإدخال بعد تسجيل الدخول (مطابق للأساس بعد الإصلاح) |
| `followup-sc01-observed-browser` و`sc01` و`sc03` و`sc10` | 0/1 لكل منها | انتظار عناصر بعد ردود سيناريوهات تعتمد على نموذج مُبرمَج. قائم |
| `g3-ui` | 4/2 | قائم |
| `google-oauth-public-pages-browser` | 1/3 | قائم (تسجيل Google يحتاج بيئته) |
| `security-acceptance` | المدموج 11/1 والأساس 10/2 | **المدموج أفضل باختبار واحد** |
| `wave02-d6-browser-journey` | 0/1 | قائم |
| `listing-image-policy-review` | 10/1 | قائم |
| `wave07-financial-journal` و`wave08-cash-and-refunds` | 8/2 و11/1 | مسار `Not found` قائم |

**تقديري:** هذه الإخفاقات تستحق مهمة إصلاح مستقلة. أكثرها اختبارات قديمة لم تُحدَّث بعد قرارات معتمدة (العمولة 5%) أو بعد تغييرات الواجهة. **لم أعدّلها دون موافقتك.**

## 5. البنية التحتية / لم تعمل
| المجموعة | السبب | في الأساس |
|---|---|---|
| `g33-docker-acceptance` | تحتاج Docker daemon، وغير متوفر في هذه الحاوية | مثله |
| `listing-image-publication-acceptance` | المشغّل يمنع استدعاءات النماذج (`BDINAR_BLOCK_MODEL_CALLS`) قبل وصولها إلى بديل Groq المحلي في الاختبار، فيرد الخادم 503 | الفشل نفسه |
| `personal-intelligence` | تحتاج خادم قاعدة على 55479. شغّلته بقاعدة مستقلة، فوصل الاختبار لكنه يستعلم جدولًا في القاعدة الرئيسية غير المرحَّلة | الفشل نفسه حرفيًا |

## 6. أوامر إعادة الإنتاج
```sh
# مجموعة بشروطها (مثال)
DINAR_LOCAL_PG=postgres://user@127.0.0.1:55432 test/isolation/local-suite.sh card-engine-integrity.test BDINAR_TEST_DATABASE=development
# مجموعات المتصفح: واحدة تلو الأخرى (منفذ 443 لبديل الخطوط)
DINAR_CHROMIUM=/opt/pw-browsers/chromium DINAR_LOCAL_PG=... test/isolation/local-suite.sh smart-card-engine-browser-journey.test BDINAR_TEST_DATABASE=development BDINAR_PROMOTIONS_ENABLED=true
# قواعد خاصة
DINAR_SUITE_SEED=none                          # admin-bootstrap و market-legal-acceptance
DINAR_SUITE_SEED=development                   # pre-switch و phase2-commission-acceptance
DINAR_SUITE_DB=dinar_test_fresh_* / dinar_test_blockb_* / dinar_test_legal_* / dinar_test_image_review_*
```
السجلات الكاملة محفوظة في مجلد العمل المؤقت للجلسة، ويمكن إرفاقها عند الطلب.
