/**
 * Runnable end-to-end demonstration of the unified conversation task session.
 *
 * It uses the same engine the conversation runtime and the card envelope use, and the same stored
 * snapshot shape. No database, no network, no model, no price:
 *   node src/scripts/task-session-demo.ts
 *
 * The script shows one conversation that moves through search, filtering, comparison, product
 * selection and recommendations, then a seller listing up to owner-approved publishing, then a
 * negotiation to mutual agreement, then switches back to an earlier task with its state intact.
 */
import {
  TASK_PIPELINES,
  applyTaskEvent,
  emptyTaskSession,
  serializeTaskSession,
  taskCardContext,
  type TaskEvent,
  type TaskSessionState,
} from "../ai/task-session/task-session.ts";

let state = emptyTaskSession("demo-conversation");
let step = 0;

const stageLine = (state: TaskSessionState): string => {
  const context = taskCardContext(state);
  if (!context) return "لا مهمة نشطة";
  const pipeline: readonly string[] = TASK_PIPELINES[context.taskKind];
  const trail = pipeline
    .map((stage, index) => (index === context.stageIndex ? `[${stage}]` : index < context.stageIndex ? stage : `·${stage}·`))
    .join(" → ");
  return `${context.taskKind}: ${trail}${context.pendingOwnerApproval ? "  (بانتظار موافقة المالك)" : ""}`;
};

function say(utterance: string, actors: string): void {
  console.log(`\n${actors}\n  «${utterance}»`);
}

function act(event: TaskEvent, card: string): void {
  const result = applyTaskEvent(state, event);
  step += 1;
  if (result.outcome.status === "REJECTED") {
    console.log(`  ✗ ${card}: رُفض (${result.outcome.code}) — ${result.outcome.message}`);
    return;
  }
  state = result.state;
  console.log(`  ✓ ${card}  taskId=${result.outcome.taskId}  seq=${result.outcome.seq}`);
  console.log(`    ${stageLine(state)}`);
}

console.log("=== عرض توحيد محرّك البطاقات والمهام في محادثة واحدة ===");
console.log(`الخطوة 0: ${stageLine(state)}`);

say("أبحث عن جوال أقل من 300 دينار", "المشتري");
act({ type: "OPEN_TASK", kind: "SEARCH", title: "جوالات", actorRole: "BUYER" }, "فتح مهمة البحث");
act({ type: "ATTACH_RESULT_SET", resultSetId: "rs-phone-1", actorRole: "BUYER" }, "نتائج الخادم (12 عرضًا)");
act({ type: "REJECT_OPTION", optionId: "listing-used-iphone", actorRole: "BUYER" }, "رفض «آيفون مستعمل»");
act({ type: "APPLY_FILTER", label: "أقل من 300 دينار", actorRole: "BUYER" }, "تصفية السعر");
act({ type: "COMPARE", optionIds: ["listing-a", "listing-b", "listing-c"], actorRole: "BUYER" }, "مقارنة 3 عروض");
const searchTask = state.activeTaskId!;

say("أريد الحذاء الرياضي مقاس 42", "المشتري");
act({ type: "OPEN_TASK", kind: "PRODUCT_SELECTION", title: "حذاء رياضي", actorRole: "BUYER" }, "مهمة منتج جديدة");
act({ type: "SELECT_OPTION", optionId: "shoe-42", actorRole: "BUYER" }, "اختيار المنتج");
act({ type: "RECOMMEND", optionIds: ["shoe-42", "socks", "insole"], actorRole: "BUYER" }, "اقتراحات اختيارية");
console.log("    البحث السابق محفوظ في الخلفية بمرحلته: " + state.tasks.find((task) => task.taskId === searchTask)!.stage);

say("انشر لي إعلان الدراجة", "البائع");
act({ type: "OPEN_TASK", kind: "SELLER_LISTING", title: "دراجة للبيع", actorRole: "SELLER" }, "تأهيل البائع");
act({ type: "ADVANCE_STAGE", stage: "DRAFT", actorRole: "SELLER" }, "مسودة الإعلان");
act({ type: "SET_FACT", key: "priceLabel", value: "120 دينار", actorRole: "SELLER" }, "سعر من سجل الخادم");
act({ type: "ADVANCE_STAGE", stage: "PREVIEW", actorRole: "SELLER" }, "معاينة الإعلان");
act({ type: "ADVANCE_STAGE", stage: "PUBLISHED", actorRole: "SELLER" }, "محاولة نشر من الموديل");
act({ type: "REQUEST_PUBLICATION", actorRole: "SELLER", ownerActorId: "owner-1" }, "طلب مراجعة النشر");
act({ type: "APPROVE_PUBLICATION", actorId: "owner-2", actorRole: "SELLER" }, "موافقة شخص آخر");
act({ type: "APPROVE_PUBLICATION", actorId: "owner-1", actorRole: "SELLER" }, "موافقة المالك");

say("أبي أتفاوض على الدراجة بـ90", "المشتري");
act({ type: "OPEN_TASK", kind: "NEGOTIATION", title: "تفاوض على الدراجة", actorRole: "BUYER" }, "فتح تفاوض");
act({ type: "SEND_OFFER", amountMinor: 90000, actorRole: "BUYER", actorId: "buyer-1" }, "عرض المشتري");
act({ type: "SEND_COUNTEROFFER", amountMinor: 100000, actorRole: "SELLER", actorId: "seller-1" }, "مضادّة البائع");
act({ type: "ACCEPT_TERMS", actorRole: "BUYER", actorId: "buyer-1" }, "موافقة متبادلة");

say("ارجع لنتائج الجوال", "المشتري");
act({ type: "SWITCH_TASK", taskId: searchTask, actorRole: "BUYER" }, "رجوع إلى مهمة البحث");
act({ type: "SET_FACT", key: "budgetLabel", value: "أقل من 300", actorRole: "BUYER" }, "تعديل بلا إعادة بدء");

console.log("\n=== الحالة المخزّنة (تُحفظ مع رسالة المساعد كـ jsonb) ===");
console.log(JSON.stringify(serializeTaskSession(state), null, 2));
console.log(`\nعدد المهام في المحادثة: ${state.tasks.length} — كل مهمة تحتفظ بمرحلتها ونتائجها.`);
console.log(`عدد الخطوات المطبّقة: ${step - 1}`);
