# Arabic Copy Review — Chat & Cards (`design-lab/ARABIC-COPY.md`)

Read-only review of user-facing Arabic strings across `artifacts/dinar/src/features/ai/` and `artifacts/dinar/src/features/`. No existing files were modified.

---

## 1. Spelling & Consistency Issues

| File & Line | Current Text | Issue | Suggested Wording |
|---|---|---|---|
| `StreamStatusBanner.tsx:17,18` | `"جاري جلب البيانات والبطاقات الموثوقة…"` / `"جاري مزامنة البطاقة..."` | Uses `"جاري"` while other components use `"جارٍ"` (standard Arabic). Also too technical (`مزامنة`). | `"جارٍ جلب البيانات…"` / `"جارٍ تحديث البطاقة…"` |
| `surface/SmartCards.tsx:278,557` | `"جاري تحديث السعر..."` / `"جاري التنفيذ"` | Inconsistent `"جاري"` vs `"جارٍ"`, and ASCII `...` instead of `…`. | `"جارٍ تحديث السعر…"` / `"جارٍ التنفيذ…"` |
| `DealCardPanel.tsx:394` | `send("الغاء اتفاق الدفع")` | Missing hamza (`الغاء` vs `إلغاء`) compared to UI label right next to it. | `send("إلغاء اتفاق الدفع")` (ensure server folds both) |
| `UsageSidebarCard.tsx:82` vs `StreamStatusBanner.tsx:17` | `"جارٍ تحميل استخدامك…"` vs `"جاري جلب البيانات…"` | Mixed `"جارٍ"` / `"جاري"` and `"..."` / `"…"`. | Standardize globally on **`"جارٍ"`** + Unicode **`…`**. |
| `SellerDraftInsight.tsx:165` | Button sends `"إلغاء المسودة"` | Matches **KF-04** failure in `evals/chat-intent`: `draft-actions.ts` `CANCEL` regex misses `"المسودة"`. | Keep button copy; apply `INTENT-FIXES.md` Fix 2 so the server accepts `"إلغاء المسودة"`. |

---

## 2. Internal / Engineering Jargon Leaking to Users

| File & Line | Current Text | Issue | Suggested Wording |
|---|---|---|---|
| `ChatComposer.tsx:182` | `"سيُرسل التسجيل إلى Groq لتحويله إلى نص؛ لا يحفظ جاسم ملف الصوت."` | Names third-party vendor `"Groq"` to shoppers; sounds technical. | `"سيُحوَّل تسجيلك إلى نص تلقائيًا؛ لا نحتفظ بالملف الصوتي."` *(put provider name in Privacy Policy)* |
| `JassimGoSellCard.tsx:67` | `"ولا تُكشف هوية أي مشترٍ أبدًا (عتبة الخصوصية ≥ 10)."` | `عتبة الخصوصية ≥ 10` is internal statistical jargon. | `"لا نكشف هوية المشترين أبدًا؛ تظهر الإحصاءات مجمّعة فقط."` |
| `JassimGoSellCard.tsx:94` | `"معدل النقر (CTR)"` | Unnecessary English acronym for non-marketing merchants. | `"نسبة النقر"` |
| `UsageSidebarCard.tsx:193` | `"الفوترة الحقيقية غير متصلة، ولا يتوفر سجل فواتير الاشتراك هنا."` | Sounds like an internal staging error (`غير متصلة`). | `"الدفع الإلكتروني غير متاح حاليًا؛ لا توجد فواتير صادرة."` |
| `CommercialSurface.tsx:63` | `"صفحة الدفع جاهزة عبر Whop ... لا تُفعَّل الخطة إلا بعد تأكيد Whop الموقّع"` | `"تأكيد Whop الموقّع"` is developer terminology. | `"صفحة الدفع جاهزة. تتفعّل باقتك تلقائيًا بمجرد تأكيد الدفع."` |
| `ExternalLinkAction.tsx:104` | `"جارٍ التحقق من إشعار الإحالة…"` | Awkward literal translation of "referral notice". | `"جارٍ تجهيز رابط المتجر…"` |
| `ExternalLinkAction.tsx:84` | `"تعذر فتح المزوّد. أعد البحث في المحادثة."` | `"المزوّد"` is backend terminology. | `"تعذر فتح الصفحة الآن. حاول البحث مرة أخرى."` |

---

## 3. Too Formal / Dense / Unclear Lines

| File & Line | Current Text | Issue | Suggested Wording |
|---|---|---|---|
| `SmartSurfaces.tsx:46` | `"ردّ المساعد — ليس تأكيدًا لأي إجراء؛ الحالة المؤكدة في «سجل جاسم» فقط"` | Heavy, legalistic sentence that slows reading inside chat. | `"هذه رسالة توضيحية فقط — راجع حالة العملية في «سجل جاسم»."` |
| `DealCardPanel.tsx:383` | `"المشتري أبلغ بالدفع؛ هذا إبلاغ وليس تأكيدًا."` | Repetitive (`أبلغ` / `إبلاغ`) and stiff. | `"أبلغ المشتري أنه دفع — لم يُؤكَّد الاستلام بعد."` |
| `StreamStatusBanner.tsx:26` | `"تعذر الاتصال مؤقتاً؛ يتم التحقق من سجل المحادثة دون تكرار العملية."` | Slightly long and passive (`يتم التحقق`). | `"انقطع الاتصال مؤقتًا؛ نتحقق من حالتك دون تكرار الطلب."` |
| `PromotionSurface.tsx:203` | `"لم يُفعّل الترويج ولم يُدفع شيء — بانتظار تأكيدك."` | Clear safety message, slightly wordy. | `"لم يبدأ الإعلان ولم يُخصم أي مبلغ — بانتظار تأكيدك."` |
| `ListingManagementPreviewCard.tsx:62` | `"تعذر تنفيذ الإجراء. حدّث المحادثة وحاول مرة أخرى."` | `"الإجراء"` is vague. | `"تعذر حفظ التعديل. حدّث الصفحة وحاول مرة أخرى."` |
| `TutorialVideoCard.tsx:164` | `"تعذر حفظ سجل التعلم الآن؛ يمكنك متابعة الشرح."` | `"سجل التعلم"` sounds unnatural. | `"تعذر حفظ تقدّمك الآن، لكن يمكنك متابعة الفيديو."` |
| `DriverLocationSharingControl.tsx:17` | `"المشاركة متوقفة مؤقتًا لأن الصفحة غير ظاهرة..."` | `"غير ظاهرة"` is stiff. | `"توقفت مشاركة الموقع مؤقتًا لأنك غادرت الصفحة. افتح جاسم لاستئنافها."` |
| `UnifiedCardShell.tsx:66` | `"الإجراءات في هذه البطاقة غير متاحة حالياً."` | Uses `حالياً` (tanwin on alif) while rest of app uses `حاليًا` (tanwin before alif). | `"الأزرار غير متاحة حاليًا."` |

---

## 4. Style Guide Recommendations (Quick Reference)
1. **Progress verbs:** Always use **`جارٍ`** (not `جاري`) with Unicode ellipsis **`…`** (not `...`).
2. **Tanwin:** Pick one standard — repo mostly uses **`حاليًا` / `مؤقتًا` / `مجددًا`** (tanwin on the letter before alif).
3. **Avoid backend words** in UI copy: replace `المزوّد`, `مزامنة`, `الموقّع`, `عتبة الخصوصية`, `Groq` with clear user-facing Arabic.
4. **Action parity:** Every button text that sends a chat phrase (like `"إلغاء المسودة"`) should have a matching test case in `evals/chat-intent/`.
