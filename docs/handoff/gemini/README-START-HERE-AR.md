# Gemini: ابدأ من هنا

**الحزمة:** هذه الحزمة كل ما تحتاجه. لا تحتاج إعادة تحليل المشروع، فكل بطاقة تحدد ملفاتها وعقودها وأوامر اختبارها.

**الكود:** فرع `claude/review-r1`. إن وصلك ملف `jassimai-review-r1.bundle` بدل الفرع:
```sh
git bundle verify jassimai-review-r1.bundle
git fetch jassimai-review-r1.bundle claude/review-r1:claude/review-r1
```

## اقرأ بهذا الترتيب

| # | الملف | لماذا |
|---|---|---|
| 1 | `docs/process/ENGINEERING-WORKING-AGREEMENT-AR.md` | من يملك ماذا، ومن يقرر |
| 2 | `docs/handoff/gemini/GEMINI-ENGINEERING-STANDARD-AR.md` | **كيف** تسلّم: البوابات، والقواعد، والفحص الذاتي، ونموذج التقرير. ملزم |
| 3 | `docs/process/LAUNCH-SCOPE-AR.md` | المهام الاثنتا عشرة الثابتة. لا مهام خارجها |
| 4 | `docs/process/LAUNCH-INTEGRATIONS-AR.md` | ما الموصول وما غير الموصول، وما المؤجل |
| 5 | `docs/process/QUALITY-LEDGER-AR.md` | السجل الذي يُحدَّث عند كل بوابة |

## مهامك الآن، بالترتيب، وكلها تبدأ معًا

**التوازي:** ملفات المهام منفصلة، فلا تعارض.

| # | البطاقة | النوع | الناتج | فرعك |
|---|---|---|---|---|
| 1 | `TASK-R1-REVIEW-CLAUDE-UNMERGED.md` | مراجعة (بلا كود) | `R1-REVIEW-REPORT.md` | `gemini/r1-review` |
| 2 | `TASK-R2-GOOGLE-WORK-AUDIT.md` | تدقيق (بلا كود) | `R2-AUDIT-REPORT.md` | `gemini/r2-audit` |
| 3 | `TASK-B2-UNIFIED-CARD-FRAME.md` | تنفيذ (CSS فقط) | كود، ولقطات، وتقرير | `gemini/b2-card-frame` |
| 4 | `TASK-B3-CONTEXT-COMPRESSOR.md` | تنفيذ (محرك واحد) | كود، واختبار جودة، وتقرير | `gemini/b3-context-compressor` |

**إن كان وقتك محدودًا:** R1 أولًا (الحزمتان D وA)، ثم B2 وB3، ثم R2.

## بعدها، ضمن نطاق الإطلاق

بطاقاتها تصلك من Claude عند حينها:
- **المهمة 4:** واجهة بطاقة الصفقة.
- **المهمة 5:** تكييف `DealCardPanel`.
- **المهمة 6:** واجهة خيارات المنتج.
- **المهمة 7:** المحركات.
- **المهمتان 8 و11:** إصلاح عيوب ملفاتك.

## قواعد لا تُكسر

1. **لا Push ولا Merge ولا Deploy** خارج فروع `gemini/*`.
2. **لا مفاتيح:** لا تحمل مفاتيح أي بيئة، ولا تطلبها في المحادثة.
3. **لا تعديل خارج المسموح:** لا تعديل على العقود أو القاعدة أو المصادقة أو الدفع، ولا على النموذج الأساسي Gemma 4.
4. **لا بطاقة من نص النموذج** (1A-3)، ولا تفعيل لما هو مؤجل.
5. **سؤال معماري؟** اكتبه في تقريرك. القرار لـ Claude، أو للمالك إن كان قرار عمل.
