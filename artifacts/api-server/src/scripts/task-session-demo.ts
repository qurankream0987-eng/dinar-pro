/**
 * Runnable demonstration of the unified conversation task session.
 *
 * It uses the same engine, the same trusted actor shape and the same stored snapshot as the
 * conversation runtime. No database, no network, no model, no price:
 *   node src/scripts/task-session-demo.ts
 *
 * This is an engine fixture. It is not evidence of the HTTP route or of a browser.
 *
 * The script shows one conversation that moves through search, filtering, comparison, product
 * selection and recommendations, then a seller listing up to owner-approved publishing, then a
 * negotiation that the seller accepts directly, then switches back to an earlier task intact.
 */
import {
  TASK_PIPELINES,
  applyTaskEvent,
  emptyTaskSession,
  serializeTaskSession,
  taskCardContext,
  type TaskActor,
  type TaskContext,
  type TaskEvent,
  type TaskSessionState,
} from "../ai/task-session/task-session.ts";

let state = emptyTaskSession("demo-conversation");
let applied = 0;

const buyer: TaskActor = { actorId: "buyer-1", role: "BUYER" };
const seller: TaskActor = { actorId: "seller-1", role: "SELLER", ownsListing: true };
const stranger: TaskActor = { actorId: "owner-2", role: "SELLER", ownsListing: true };

const stageLine = (state: TaskSessionState): string => {
  const context = taskCardContext(state);
  if (!context) return "لا مهمة نشطة";
  const pipeline: readonly string[] = TASK_PIPELINES[context.taskKind];
  const trail = pipeline
    .map((stage, index) => (index === context.stageIndex ? `[${stage}]` : index < context.stageIndex ? stage : `·${stage}·`))
    .join(" → ");
  return `${context.taskKind}: ${trail}${context.pendingOwnerApproval ? "  (بانتظار موافقة المالك)" : ""}`;
};

function say(utterance: string, who: string): void {
  console.log(`\n${who}\n  «${utterance}»`);
}

function act(event: TaskEvent, card: string, actor: TaskActor, context: TaskContext = {}): void {
  const result = applyTaskEvent(state, event, actor, context);
  if (result.outcome.status === "REJECTED") {
    console.log(`  ✗ ${card}: رُفض (${result.outcome.code}) — ${result.outcome.message}`);
    return;
  }
  state = result.state;
  applied += 1;
  console.log(`  ✓ ${card}  taskId=${result.outcome.taskId}  seq=${result.outcome.seq}`);
  console.log(`    ${stageLine(state)}`);
}

console.log("=== عرض توحيد محرّك البطاقات والمهام في محادثة واحدة ===");
console.log(`الخطوة 0: ${stageLine(state)}`);

say("أبحث عن جوال أقل من 300 دينار", "المشتري");
act({ type: "OPEN_TASK", kind: "SEARCH", title: "جوالات" }, "فتح مهمة البحث", buyer);
act({ type: "ATTACH_RESULT_SET", resultSetId: "rs-phone-1" }, "نتائج الخادم (12 عرضًا)", buyer);
act({ type: "REJECT_OPTION", optionId: "listing-used-iphone" }, "رفض «آيفون مستعمل»", buyer);
act({ type: "APPLY_FILTER", label: "أقل من 300 دينار" }, "تصفية السعر", buyer);
act({ type: "COMPARE", optionIds: ["listing-a", "listing-b", "listing-c"] }, "مقارنة 3 عروض", buyer);
const searchTask = state.activeTaskId!;

say("أريد الحذاء الرياضي مقاس 42", "المشتري");
act({ type: "OPEN_TASK", kind: "PRODUCT_SELECTION", title: "حذاء رياضي" }, "مهمة منتج جديدة", buyer);
act({ type: "SELECT_OPTION", optionId: "shoe-42" }, "اختيار المنتج", buyer);
act({ type: "RECOMMEND", optionIds: ["shoe-42", "socks", "insole"] }, "اقتراحات اختيارية", buyer);
console.log("    البحث السابق محفوظ في الخلفية بمرحلته: " + state.tasks.find((task) => task.taskId === searchTask)!.stage);

say("انشر لي إعلان الدراجة", "البائع");
act({ type: "OPEN_TASK", kind: "SELLER_LISTING", title: "دراجة للبيع" }, "تأهيل البائع", seller);
act({ type: "REQUEST_PUBLICATION" }, "طلب مراجعة قبل المسودة", seller);
act({ type: "ADVANCE_STAGE", stage: "DRAFT" }, "مسودة الإعلان", seller);
act({ type: "SET_FACT", key: "priceLabel", value: "120 دينار" }, "سعر من سجل الخادم", seller);
act({ type: "ADVANCE_STAGE", stage: "PREVIEW" }, "معاينة الإعلان", seller);
act({ type: "ADVANCE_STAGE", stage: "PUBLISHED" }, "محاولة نشر من الموديل", seller);
act({ type: "REQUEST_PUBLICATION" }, "طلب مراجعة النشر", seller);
act({ type: "APPROVE_PUBLICATION" }, "موافقة شخص آخر", stranger);
act({ type: "APPROVE_PUBLICATION" }, "موافقة المالك الموثّق", seller);

say("أبي أتفاوض على الدراجة بـ90", "المشتري");
act({ type: "OPEN_TASK", kind: "NEGOTIATION", title: "تفاوض على الدراجة" }, "فتح تفاوض", buyer, {
  listingOwnerActorId: seller.actorId,
});
act({ type: "SEND_OFFER", amountMinor: 90000 }, "عرض المشتري", buyer);
act({ type: "SEND_COUNTEROFFER", amountMinor: 100000 }, "مضادّة بائع غير موثّق", { actorId: "seller-9", role: "SELLER", ownsListing: true });
act({ type: "ACCEPT_TERMS" }, "قبول البائع المباشر للعرض الأصلي", seller);

say("ارجع لنتائج الجوال", "المشتري");
act({ type: "SWITCH_TASK", taskId: searchTask }, "رجوع إلى مهمة البحث", buyer);
act({ type: "SET_FACT", key: "budgetLabel", value: "أقل من 300" }, "تعديل بلا إعادة بدء", buyer);

console.log("\n=== الحالة المخزّنة (تُحفظ مع رسالة المساعد كـ jsonb) ===");
console.log(JSON.stringify(serializeTaskSession(state), null, 2));
console.log(`\nعدد المهام في المحادثة: ${state.tasks.length} — كل مهمة تحتفظ بمرحلتها ونتائجها.`);
console.log(`عدد الخطوات المطبّقة: ${applied}`);
