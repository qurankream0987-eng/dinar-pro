# G-18A (تحضير): إصلاح الاختبارات التي كانت تفشل قبل المرحلة A

الحالة: محلي فقط (MOCK، PG16). لم يُختبر في Staging ولا Production، ولم يُغيَّر أي متغير.

نقطة البداية: 40 حزمة فشلت على PG16 وPG18 معًا وعلى الأساس `dadcae8` (انظر G-17).

## أعطال حقيقية أُصلحت في الشيفرة

| الالتزام | العطل | السبب | الإصلاح |
|---|---|---|---|
| `b36a7d6` | استثناء المالك من حارس Gemma لا يصل إلى نموذج الصور | `visionEnv` يحذف كل متغيرات `DINAR_AI_*`، ومنها `DINAR_AI_ALLOW_NON_GEMMA` | السياسة العامة تنتقل إلى خانة الصور، واختبار يثبت أن الحارس ما زال يعمل دونها |
| `09df103` | النص الذي يكتبه المستخدم في الثانية الأولى يُمسح | `CartProvider` يغلّف التطبيق كله بمفتاح حسب المستخدم، فعند انتهاء تحميل الحساب يُعاد تركيب التطبيق كله. ظهر بعد `9161467` (تسريع التحميل)، وحُدِّد بـ git bisect | السلة تُصفَّر وحدها، والتطبيق لم يعد ابنًا للعنصر ذي المفتاح |
| `09df103` | تمرير أفقي 6px على عرض 390 | اسم العلامة في الشريط العلوي يُخفى تحت 390 فقط | يُخفى حتى 430 |
| `a3eb370` | قبول اتفاقية Connect يفشل دائمًا (404 ثم 400) | تعديل واجهة g4 (`329615e`) غيّر المسار والجسم إلى عقد غير موجود في الخادم | استعادة مسار الخادم وعقده: `expectedDigest` و`accept` و`idempotencyKey`، ثم إعادة قراءة القائمة |

## اختبارات قديمة حُدِّثت لتطابق القواعد الحالية (`b36a7d6`، `a37b41b`)

- **AG01 وvisual-search وvision-metering:** التهيئات تستعمل نماذج غير Gemma في staging، فصرّحت بالاستثناء الذي تعتمد عليه.
- **admin-bootstrap:** السوق مفعّل أصلًا من الترحيلات، فالاختبار يتحقق الآن أن الإعداد الأولي لا يغيّر حالته.
- **AI-F04:** نص الاختبار كان يلتقطه مسار استرجاع الصفقات قبل النموذج، فأُعيدت صياغته. الاختبار يتحقق فعلًا من رفض الأداة.
- **F4-21:** قرار المالك 2026-12-04 يشترط تأكيد الطرفين، فأُضيف تأكيد البائع إلى رحلة المتصفح.

## سبب بيئي لا عيب في الشيفرة

- g2 G2-36B وwave07 تحتاج `BDINAR_WAVE4_ACCEPTANCE=development`. معه: g2 92/92، وwave07 10/10.

## النتيجة

| الحزمة | قبل | بعد |
|---|---|---|
| advanced-general-ai | 13/14 | 14/14 |
| visual-search | 11/12 | 12/12 |
| engineering-vision-metering | 2/4 | 4/4 |
| admin-bootstrap | 4/5 | 5/5 |
| ai-foundation-acceptance | 13/14 | 14/14 |
| block-f4-driver | 47/48 | 48/48 |
| smart-card-engine-browser | 0/1 | 1/1 |
| connect-cards-browser | 1/2 | 2/2 |
| connect-finance-browser | 0/1 | 1/1 |
| connect-modes-browser | 0/1 | 1/1 |
| g2-smart-conversation (مع العلم) | 91/92 | 92/92 |
| wave07-financial-journal (مع العلم) | 8/10 | 10/10 |
| web | 179/179 | 179/179 |
| typecheck | نظيف | نظيف |

## ما بقي (للمراجعة مع جوجل بعد الدمج)

**اختبارات متصفح تتعارض مع تغييرات واجهة جوجل.** يلزم قرار لكل حالة: هل الاختبار قديم، أم الواجهة تراجعت؟
- conversation-stream-recovery: زر `button-verify-ai-turn` لا يظهر.
- w02u3: لا توجد منطقة `role=status` لإعلان التقدم، وهذه مسألة إتاحة.
- sc01/sc03/sc10، وfollowup-sc01، وcontact-browser-microclosure، وwelcome-ads، وg3-ui، وcommand-e-ui (حركة الدخول)، وexperience-upgrade (بطاقة الدخول في المحادثة)، وgoogle-oauth-public-pages.

**بيئة غير متوفرة هنا:**
- `BDINAR_LOG_SCAN=1`: block-d D16، g-final، g1-provider.
- Docker: g33.
- قواعد مخصصة أو حارس قاعدة Replit: fresh-environment، market-legal، wave4-payment، whop-platform، phase1، phase2، pre-switch، model-tiers، listing-pricing، listing-image-publication، personal-intelligence.

**مؤجل مع PDF/OCR:** catalog-import-browser، وlisting-image-policy-review (OCR).
