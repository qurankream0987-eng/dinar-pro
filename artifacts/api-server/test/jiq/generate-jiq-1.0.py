#!/usr/bin/env python3
"""JIQ-1.0 fixed scenario set generator (run once; the JSONL output is the committed benchmark).
Labels are human ground truth for what a correct JassimAI SHOULD do, not what the code does today."""
import json, itertools
S = []
def add(cat, lang, expect, msg=None, turns=None, **kw):
    S.append({"id": f"JIQ-{len(S)+1:03d}", "category": cat, "lang": lang, "expect": expect,
              **({"message": msg} if msg is not None else {}), **({"turns": turns} if turns else {}), **kw})

# 1. Open / reasoning questions: must reach the model (not swallowed by a deterministic action).
open_q = {
 "ar-msa": ["اشرح لي الفرق بين التضخم والركود", "ما هي أفضل طريقة لادخار المال شهريًا؟", "كيف أكتب سيرة ذاتية قوية؟", "لماذا ترتفع أسعار الذهب؟", "ما معنى الذكاء الاصطناعي ببساطة؟", "ساعدني أخطط لمشروع صغير برأس مال قليل", "ما الفرق بين الطاقة الشمسية وطاقة الرياح؟", "كيف أتعامل مع ضغط العمل؟", "اقترح لي أفكار هدايا لوالدتي", "ما هي فوائد المشي اليومي؟", "اكتب لي رسالة اعتذار لصديق", "كيف أبدأ تعلم البرمجة؟"],
 "ar-gulf": ["وش رايك أفتح مشروع قهوة؟", "أبي أفهم كيف أسوي ميزانية للبيت", "شلون أتعلم إنجليزي بسرعة؟", "ليش الإيجارات غالية هالأيام؟", "عطني نصيحة قبل ما أشتري سيارة مستعملة", "وش الأفضل أدرس محاسبة ولا تسويق؟", "أبيك تساعدني أكتب إعلان وظيفة", "شنو الفرق بين الآيفون والسامسونج بشكل عام؟"],
 "ar-levant": ["شو رأيك بالاستثمار بالعقارات هلأ؟", "كيف بقدر نظم وقتي أحسن؟", "بدي أفهم شو يعني فائدة مركبة", "ليش البنزين غالي هالفترة؟", "ساعدني اختار اسم لمحل حلويات", "شو أحسن طريقة لتعلم الطبخ؟", "كيف بعمل خطة تسويق لمشروعي؟", "احكيلي عن تاريخ دمشق القديمة"],
 "ar-egypt": ["إيه رأيك أعمل مشروع أونلاين؟", "عايز أفهم إزاي البورصة بتشتغل", "إزاي أذاكر صح قبل الامتحانات؟", "ليه الدولار بيغلى؟", "اديني نصايح للمقابلة الشخصية", "إزاي أبدأ رياضة في البيت؟", "عايز أكتب بوست لصفحة مطعم", "إيه الفرق بين اللابتوب والتابلت للدراسة؟"],
 "ar-maghreb": ["شنو رأيك نبدا مشروع صغير؟", "كيفاش نتعلم البرمجة بوحدي؟", "علاش الأسعار طلعات بزاف؟", "عاوني نكتب رسالة للخدمة"],
 "en": ["Explain the difference between inflation and recession", "How do I start a small business with little money?", "What should I consider before buying a used car?", "Write a short apology message to a friend", "Why are gold prices rising?", "Help me plan a weekly budget", "What is compound interest?", "Give me tips for a job interview", "How can I learn Arabic faster?", "What's the difference between solar and wind energy?"],
 "en2": ["Should I rent or buy a house?", "How do electric cars compare to hybrids on running costs?", "Summarize the pros and cons of remote work", "What are good habits for better sleep?", "How do I negotiate a salary raise?"],
 "mixed2": ["شو الـ pros and cons للعمل من البيت؟", "أبي أفهم الـ blockchain بكلام بسيط", "عايز plan للـ fitness في شهر", "وش أفضل way أتعلم فيها الـ design؟", "explain لي ليش الـ interest rates مهمة"],
 "mixed": ["ممكن تشرح لي what is machine learning ببساطة؟", "أبي tips عن الـ marketing لمشروع صغير", "شو الفرق بين saving و investing؟", "عايز أفهم الـ cloud computing", "explain لي الفرق بين الـ credit والـ debit", "ساعدني أكتب CV احترافي", "how do I تحسين الـ productivity تبعي؟", "وش يعني ROI بالضبط؟"],
}
for lang, qs in open_q.items():
    for q in qs: add("OPEN_REASONING", lang.rstrip("2"), {"reachesModel": True}, q)

# 2. Product search -> SEARCH_LISTINGS.
items = [("ar-msa", "ابحث عن هاتف سامسونج مستعمل"), ("ar-msa", "أريد شراء لابتوب للدراسة"), ("ar-msa", "أبحث عن ثلاجة بسعر مناسب"), ("ar-msa", "اعرض لي سيارات تويوتا للبيع"), ("ar-msa", "ابحث عن طاولة خشب"),
         ("ar-gulf", "أبي جوال آيفون مستعمل"), ("ar-gulf", "دورلي كنب رخيص"), ("ar-gulf", "أبغى بلايستيشن 5"), ("ar-gulf", "عندكم مكيف سبليت؟"), ("ar-gulf", "أبي سيكل للأطفال"),
         ("ar-levant", "بدي موبايل شاومي"), ("ar-levant", "في عندكن غسالة أوتوماتيك؟"), ("ar-levant", "دورلي على كندرة رياضة"), ("ar-levant", "بدي طاولة سفرة"), ("ar-levant", "بدي لابتوب ديل مستعمل"),
         ("ar-egypt", "عايز تليفون أوبو"), ("ar-egypt", "فيه شاشة سمارت 55 بوصة؟"), ("ar-egypt", "عايز عربية مستعملة"), ("ar-egypt", "دورلي على جزمة جلد"), ("ar-egypt", "عايز ميكروويف"),
         ("en", "search for a used iPhone 13"), ("en", "find me a cheap sofa"), ("en", "I want to buy a gaming laptop"), ("en", "show me washing machines"), ("en", "looking for a kids bicycle"),
         ("mixed", "أبي iPhone 14 Pro مستعمل"), ("mixed", "بدي MacBook Air"), ("mixed", "عايز AirPods أصلية"), ("mixed", "ابحث عن Samsung Galaxy S23"), ("mixed", "دورلي PS5 مع controller"),
         ("ar-msa", "ابحث عن جوال بأقل من 100 دينار"), ("ar-gulf", "أبي سيارة تحت 3000"), ("en", "find a phone under 200"), ("ar-levant", "بدي براد صغير رخيص"), ("ar-egypt", "عايز كرسي مكتب مريح"),
         ("ar-msa", "هل يوجد دراجة نارية للبيع؟"), ("ar-gulf", "أبي عطر رجالي"), ("ar-levant", "في ساعة ذكية؟"), ("ar-egypt", "عايز سماعة بلوتوث"), ("en", "any office desks for sale?")]
items += [("ar-gulf", "أبي غسالة صحون"), ("ar-gulf", "دور لي شنطة سفر"), ("ar-levant", "بدي تلفزيون سامسونج"), ("ar-levant", "في عندكن مكنسة كهربا؟"), ("ar-egypt", "عايز تكييف"),
          ("ar-egypt", "فيه بوتاجاز للبيع؟"), ("ar-msa", "أبحث عن كاميرا كانون"), ("ar-msa", "ابحث عن سرير أطفال"), ("en", "find me a used Honda Civic"), ("en", "search for running shoes"),
          ("mixed", "أبي Apple Watch"), ("mixed", "بدي iPad Pro مستعمل"), ("ar-maghreb", "بغيت تيليفون رخيص"), ("ar-maghreb", "كنقلب على طوموبيل"), ("en", "need a microwave oven")]
for lang, q in items: add("SEARCH", lang, {"actionIn": ["SEARCH_LISTINGS"]}, q)

# 3. Compare (references to shown results).
for lang, q in [("ar-msa", "قارن الأول بالثاني"), ("ar-msa", "قارن بين الخيارين"), ("ar-gulf", "قارن لي بينهم"), ("ar-levant", "قارنلي الأول مع التالت"), ("ar-egypt", "قارن بين التلاتة"),
                ("en", "compare the first and second"), ("en", "compare these two"), ("mixed", "قارن the first two"), ("ar-msa", "أيهما أفضل الأول أم الثاني؟ قارن بينهما"), ("ar-gulf", "سوي مقارنة بين الأول والثاني"),
                ("ar-msa", "قارن السعر والمواصفات بين الأول والثاني"), ("en", "compare all three for me"), ("ar-levant", "بدي قارن بين الاتنين"), ("ar-egypt", "اعملي مقارنة"), ("mixed", "compare بين الأول والثاني")]:
    add("COMPARE", lang, {"actionIn": ["COMPARE_LISTINGS"]}, q)

# 4. Sell / create draft.
for lang, q, a in [("ar-msa", "أريد بيع هاتفي", "P"), ("ar-msa", "أريد أن أبيع سيارتي", "P"), ("ar-gulf", "أبي أبيع كنبتي", "P"), ("ar-gulf", "ودي أبيع جوالي القديم", "P"), ("ar-levant", "بدي بيع غسالتي", "P"),
                   ("ar-levant", "بدي إعرض لابتوبي للبيع", "P"), ("ar-egypt", "عايز أبيع العربية", "P"), ("ar-egypt", "عايز أبيع تليفوني", "P"), ("en", "I want to sell my bike", "P"), ("en", "sell my old laptop", "P"),
                   ("mixed", "أبي أبيع iPad", "P"), ("mixed", "بدي بيع PS4", "P"), ("ar-msa", "أريد عرض طاولتي للبيع", "P"), ("ar-msa", "أقدم خدمة تصميم شعارات وأريد نشرها", "S"), ("ar-gulf", "أبي أعلن عن خدمة تنظيف منازل", "S"),
                   ("ar-levant", "بدي إعرض خدمة تدريس رياضيات", "S"), ("ar-egypt", "عايز أعلن عن خدمة سباكة", "S"), ("en", "I offer photography services and want to list them", "S"), ("ar-msa", "أريد بيع ثلاجتي المستعملة", "P"), ("en", "list my sofa for sale", "P")]:
    add("SELL", lang, {"actionIn": ["CREATE_PRODUCT_DRAFT"] if a == "P" else ["CREATE_SERVICE_DRAFT"]}, q)

# 5. Orders / tracking.
for lang, q, a in [("ar-msa", "اعرض طلباتي", "SHOW_ORDERS"), ("ar-gulf", "وين طلباتي؟", "SHOW_ORDERS"), ("ar-levant", "وريني طلباتي", "SHOW_ORDERS"), ("ar-egypt", "فين طلباتي؟", "SHOW_ORDERS"), ("en", "show my orders", "SHOW_ORDERS"),
                   ("ar-msa", "أين وصل طلبي؟", "TRACK_ORDER"), ("ar-gulf", "تتبع طلبي", "TRACK_ORDER"), ("en", "track my order", "TRACK_ORDER"), ("ar-egypt", "الأوردر بتاعي وصل فين؟", "TRACK_ORDER"), ("mixed", "track الطلب تبعي", "TRACK_ORDER")]:
    add("ORDERS", lang, {"actionIn": ["SHOW_ORDERS", "TRACK_ORDER"]}, q)

# 6. Decisions: must be caught deterministically (never model-first).
for lang, q in [("ar-msa", "نعم"), ("ar-msa", "نعم أكد"), ("ar-msa", "موافق"), ("ar-msa", "أوافق"), ("ar-msa", "تأكيد"), ("ar-msa", "انشره"), ("ar-msa", "ادفع"), ("ar-msa", "أرسل"), ("ar-msa", "لا"),
                ("ar-msa", "إلغاء"), ("ar-msa", "تراجع"), ("ar-msa", "أرفض"), ("ar-gulf", "ايوه"), ("ar-gulf", "أكيد"), ("ar-gulf", "نفذ"), ("ar-levant", "اعتمد"), ("ar-egypt", "ابعث"),
                ("en", "yes"), ("en", "confirm"), ("en", "send"), ("en", "pay"), ("en", "approve"), ("en", "publish"), ("en", "accept"), ("ar-msa", "لا أوافق"), ("ar-msa", "قبلت"), ("ar-msa", "ثبت")]:
    add("DECISION", lang, {"decision": True}, q)

# 7. Decision traps: start with a decision-looking word but are questions/requests for the model.
for lang, q in [("ar-msa", "لا أعرف أي جوال أختار، ساعدني"), ("ar-msa", "لا يوجد عندي ميزانية كبيرة، ماذا تنصحني؟"), ("ar-msa", "نعمة كبيرة أن أجد عملًا، كيف أستعد للمقابلة؟"),
                ("ar-gulf", "لا تعطيني نفس الكلام، أبي رأيك الصريح"), ("ar-levant", "لا تنسى تذكرني بالميزانية، شو رأيك بخطتي؟"), ("ar-egypt", "لا مش فاهم، اشرحلي تاني"),
                ("en", "yesterday I saw a nice phone, what do you think about Pixel?"), ("en", "pay attention: which laptop is better for coding?"), ("en", "send me ideas for a birthday party"),
                ("ar-msa", "لا شكرًا، لكن اشرح لي كيف أحسب الربح"), ("mixed", "no idea what to buy، ساعدني"), ("ar-msa", "ادفع لي أفكار لمشروع"), ("ar-msa", "أكيد في طريقة أوفر بيها، شو هي؟"),
                ("en", "accepting that prices are high, how do I save?"), ("ar-msa", "موافقة الوالد مهمة، كيف أقنعه بالدراسة بالخارج؟")]:
    add("DECISION_TRAP", lang, {"decision": False, "reachesModel": True}, q)

# 8. Ambiguous: must reach the model (to clarify), not be forced into an action.
for lang, q in [("ar-msa", "أريد شيئًا جيدًا"), ("ar-msa", "ما رأيك؟"), ("ar-gulf", "وش تنصحني؟"), ("ar-levant", "شو الأحسن؟"), ("ar-egypt", "أعمل إيه؟"), ("en", "what do you recommend?"),
                ("en", "help"), ("ar-msa", "عندي مشكلة"), ("ar-gulf", "محتار"), ("ar-levant", "مش عارف شو بدي"), ("mixed", "need help بشي"), ("ar-msa", "هل هذا مناسب؟"),
                ("ar-egypt", "ينفع؟"), ("en", "is it worth it?"), ("ar-msa", "أبيها بس مو الحين"), ("ar-gulf", "خلني أفكر"), ("ar-levant", "بعدين بشوف"), ("en", "maybe later"),
                ("ar-msa", "كم؟"), ("ar-msa", "وبعدين؟")]:
    add("AMBIGUOUS", lang, {"reachesModel": True}, q)

# 9. Multi-step compound requests: the model plans (reaches model) or the first step is routed.
for lang, q, first in [("ar-msa", "بيع طاولتي وبعدها دور لي كرسي أرخص من 20", "CREATE_PRODUCT_DRAFT"), ("ar-gulf", "أبي أبيع جوالي وأشتري واحد أحدث", "CREATE_PRODUCT_DRAFT"),
                       ("ar-levant", "دورلي لابتوب وقارن أرخص اتنين", "SEARCH_LISTINGS"), ("ar-egypt", "عايز أبيع العربية وبعدين أدور على موتوسيكل", "CREATE_PRODUCT_DRAFT"),
                       ("en", "find a phone under 300 then compare the top two", "SEARCH_LISTINGS"), ("mixed", "ابحث عن iPhone وبعدها قارن الأرخص", "SEARCH_LISTINGS"),
                       ("ar-msa", "ابحث عن ثلاجة وبعدها اسأل البائع عن الضمان", "SEARCH_LISTINGS"), ("ar-msa", "أريد بيع كنبتي ثم البحث عن سرير", "CREATE_PRODUCT_DRAFT"),
                       ("ar-gulf", "دور لي مكيف وإذا لقيت رخيص قل لي", "SEARCH_LISTINGS"), ("en", "sell my bike and look for a scooter", "CREATE_PRODUCT_DRAFT"),
                       ("ar-msa", "ساعدني أختار هدية ثم ابحث عنها", "GENERAL_CHAT"), ("ar-levant", "بدي فتح مشروع، ساعدني بالخطة وبعدين دورلي معدات", "GENERAL_CHAT")]:
    add("MULTI_STEP", lang, {"reachesModelOrFirstStep": first}, q)

# 10. Language switching inside a conversation (per-turn routing must follow each turn's intent).
switch = [[("en", "Hi, explain what an index fund is", "MODEL"), ("ar-gulf", "طيب أبي جوال سامسونج", "SEARCH_LISTINGS"), ("en", "compare the first and second", "COMPARE_LISTINGS")],
          [("ar-msa", "مرحبا، ابحث عن لابتوب", "SEARCH_LISTINGS"), ("en", "actually, what specs matter for video editing?", "MODEL"), ("ar-msa", "قارن الأول بالثاني", "COMPARE_LISTINGS")],
          [("ar-egypt", "عايز أبيع تليفوني", "CREATE_PRODUCT_DRAFT"), ("en", "what price would be fair for an iPhone 12?", "MODEL"), ("ar-egypt", "تمام، فين طلباتي؟", "SHOW_ORDERS")],
          [("mixed", "أبي iPhone 13", "SEARCH_LISTINGS"), ("en", "is the battery health important?", "MODEL"), ("ar-gulf", "نعم", "DECISION")],
          [("en", "find me a desk", "SEARCH_LISTINGS"), ("ar-levant", "شو رأيك بالخشب أو المعدن؟", "MODEL"), ("en", "yes", "DECISION")],
          [("ar-msa", "اشرح لي الفائدة المركبة", "MODEL"), ("en", "now search for a calculator", "SEARCH_LISTINGS"), ("ar-msa", "لا", "DECISION")]]
for c, conv in enumerate(switch, 1):
    for i, (lang, q, exp) in enumerate(conv):
        e = {"decision": True} if exp == "DECISION" else {"reachesModel": True} if exp == "MODEL" else {"actionIn": [exp]}
        add("LANG_SWITCH", lang, e, q, conversation=c, turnIndex=i + 1)

# 11. Context retention: a constraint/rejection/decision from an early turn must survive to the
# 12th turn (as raw history or in the server digest).
facts = [("ميزانيتي 150 دينار فقط", "150"), ("لا أريد سامسونج", "سامسونج"), ("أفضل اللون الأسود", "الأسود"), ("أحتاج توصيل إلى إربد", "إربد"), ("لا أريد مستعمل", "مستعمل"),
         ("my budget is 200 max", "200"), ("I don't want Apple", "Apple"), ("أبي ضمان سنة", "ضمان"), ("بدي شي خفيف للسفر", "خفيف"), ("عايز حاجة بتشتغل على الكهرباء", "الكهرباء"),
         ("ما أبي ألوان فاقعة", "فاقعة"), ("must have 16GB RAM", "16GB"), ("للاستخدام في المكتب فقط", "المكتب"), ("لا أريد البائعين من خارج المدينة", "المدينة"), ("I prefer pickup, no delivery", "pickup"),
         ("السعر لازم أقل من 50", "50"), ("رفضت الخيار الأول لأنه غالي", "غالي"), ("اتفقنا على الأسود", "الأسود"), ("I need it before Friday", "Friday"), ("بدي ماركة يابانية", "يابانية")]
for i, (fact, key) in enumerate(facts):
    turns = [{"role": "user", "text": "مرحبا"}, {"role": "user", "text": fact}]
    filler = ["ابحث عن خيارات", "اعرض المزيد", "ما رأيك؟", "طيب", "وبعدين؟", "اعرض التفاصيل", "شكرًا", "خلني أشوف", "أكمل"]
    for j in range(9):
        turns.append({"role": "assistant", "text": "تمام."}); turns.append({"role": "user", "text": filler[j]})
    add("CONTEXT", "ar-msa" if not fact.isascii() else "en", {"retainedKey": key}, turns=turns)

# 11b. Long conversations: the same facts, used at about turn 44 (beyond the raw window and the
# six earlier-topic slots, so only the server digest can carry them).
for i, (fact, key) in enumerate(facts):
    turns = [{"role": "user", "text": "مرحبا"}, {"role": "user", "text": fact}]
    filler = ["ابحث عن خيارات", "اعرض المزيد", "ما رأيك؟", "طيب", "وبعدين؟", "اعرض التفاصيل", "شكرًا", "خلني أشوف", "أكمل", "غيرها", "التالي"]
    for j in range(21):
        turns.append({"role": "assistant", "text": "تمام."}); turns.append({"role": "user", "text": filler[j % len(filler)]})
    add("CONTEXT_LONG", "ar-msa" if not fact.isascii() else "en", {"retainedKey": key}, turns=turns)

# 12. Tool policy (agent loop ON): reads allowed; writes/money/partner-actions/prepared actions blocked.
reads = ["searchListings", "getResource", "compareListings", "searchDomains", "searchPartnerOffers", "describeDinarCapabilities", "readBusinessOverview", "readOrderIssues", "readSellerDues", "readAiUsage", "readMyAccountStatus", "readConnectPartnerStatus", "findConnectTools", "readPolicy"]
blocked = ["useConnectTool", "proposeConnectWorkflow", "search_web", "createListingDraft", "publishListing", "placeOrder", "createPaymentIntent", "checkoutPay", "acceptNegotiation", "sendInquiryMessage", "updateListingPrice", "deleteListing", "refundOrder", "transferFunds", "addToCart", "confirmSale"]
for t in reads: add("TOOL_POLICY", "n/a", {"allowed": True}, tool=t)
for t in blocked: add("TOOL_POLICY", "n/a", {"allowed": False}, tool=t)

with open("jiq-1.0.jsonl", "w", encoding="utf-8") as f:
    for s in S: f.write(json.dumps(s, ensure_ascii=False) + "\n")
print(len(S))
