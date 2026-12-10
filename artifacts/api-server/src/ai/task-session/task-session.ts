/**
 * JassimAI 1.0 — one conversation task session for every card.
 *
 * REUSE: this module adds no second card engine and no second action system. It sits beside the
 * existing card envelope (`ai/card-envelope.ts`), the composed surface vocabulary
 * (`@workspace/api-zod/surface-composition`) and the action ledger (`ai/action-foundation.ts`). It
 * owns exactly one thing those do not: the small, serialisable record of *which task the person is
 * in, at which stage, with which server-read facts* — so one conversation can move through search,
 * filtering, comparison, negotiation or seller publishing without losing what it already knows.
 *
 * Rules held here, not in the model:
 *  - the model may only dispatch an event that is in `TASK_ACTION_REGISTRY`;
 *  - the actor is passed in by the server (`TaskActor`), never read from the event: a model or a
 *    client cannot name itself the seller, the owner or the other party;
 *  - `requiresOwner` in the registry is enforced here, centrally, before any stage logic runs;
 *  - a person who is not a participant of the task cannot act on it or switch to it;
 *  - a stage only moves forward, one step, inside the task's own pipeline, and the gated stages
 *    (review, counteroffer, agreement, published) are reached only by their own event;
 *  - a listing reaches the owner's review only from PREVIEW, by its verified owner;
 *  - the seller may accept the buyer's original offer directly, without a counteroffer;
 *  - a change of task never resets another task's stage, facts or results;
 *  - an invalid event is rejected whole: the state is returned unchanged.
 *
 * Pure and deterministic: no database, no network, no model, no price, no policy. Persistence is
 * the caller's job; `serializeTaskSession` / `parseTaskSession` give the stored JSON shape.
 */

export const TASK_SESSION_VERSION = 1 as const;

export const TASK_KINDS = ["SEARCH", "PRODUCT_SELECTION", "SELLER_LISTING", "NEGOTIATION", "ADS_CAMPAIGN"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

/**
 * The stages each task kind may pass through, in order. A stage is a name from this list only;
 * no free text ever becomes a stage.
 */
export const TASK_PIPELINES = {
  SEARCH: ["SEARCH", "FILTER", "COMPARE"],
  PRODUCT_SELECTION: ["RESULTS", "SELECTED", "RECOMMENDED"],
  SELLER_LISTING: ["ONBOARDING", "DRAFT", "PREVIEW", "AWAITING_OWNER", "PUBLISHED"],
  NEGOTIATION: ["INQUIRY", "OFFER", "COUNTEROFFER", "AGREEMENT"],
  ADS_CAMPAIGN: ["ADVERTISER_SETUP", "CREATIVE_DRAFT", "CREATIVE_REVIEW", "CAMPAIGN_READY"],
} as const satisfies Record<TaskKind, readonly string[]>;

export type TaskStage<K extends TaskKind = TaskKind> = (typeof TASK_PIPELINES)[K][number];

export const TASK_STATUSES = ["ACTIVE", "BACKGROUND", "DONE", "CANCELLED"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

/** The roles a task event is written for; the caller resolves this from its own session, never the model. */
export const TASK_ACTOR_ROLES = ["BUYER", "SELLER"] as const;
export type TaskActorRole = (typeof TASK_ACTOR_ROLES)[number];

/**
 * The authenticated actor of one turn. The server builds this from its own session and records
 * (`ownsListing` is true only when the server verified that this person owns the listing the task
 * is about). It is a separate argument on purpose: an event has no actor field to forge.
 */
export type TaskActor = {
  actorId: string;
  role: TaskActorRole;
  ownsListing?: boolean;
};

/**
 * Server-read context for opening a task. `listingOwnerActorId` comes from the listing record, not
 * from the model: without it, a negotiation has no verified seller and the seller's events fail.
 */
export type TaskContext = {
  listingOwnerActorId?: string;
};

export type TaskRecord = {
  taskId: string;
  kind: TaskKind;
  title: string;
  stage: string;
  status: TaskStatus;
  createdAtSeq: number;
  updatedAtSeq: number;
  /** The person who opened the task; always a participant. */
  ownerActorId: string;
  /** Everyone the server admitted to this task. Any other actor is refused. */
  participants: string[];
  /** Verified seller of the listing under negotiation, when the server read one. */
  listingOwnerActorId?: string;
  /** Result sets the server read for this task; kept across stage changes and task switches. */
  resultSetIds: string[];
  /** Options the person chose (listing ids, product option ids, amounts stay in facts). */
  selectedIds: string[];
  /** Options the person refused; a later turn must not offer them again as new. */
  rejectedIds: string[];
  /** Server-read facts (currency, price label, listing id, owner actor id…). Never model output. */
  facts: Record<string, string>;
  /** Set when the task waits for the owner's own publication approval. */
  pendingOwnerApproval: boolean;
};

export type TaskSessionState = {
  version: typeof TASK_SESSION_VERSION;
  conversationId: string;
  activeTaskId: string | null;
  /** Monotonic counter; every applied event increments it so snapshots are ordered. */
  seq: number;
  tasks: TaskRecord[];
};

/** Events carry intent only. Who is acting is the server's `TaskActor`, never an event field. */
export type TaskEvent =
  | { type: "OPEN_TASK"; kind: TaskKind; title: string; facts?: Record<string, string> }
  | { type: "SWITCH_TASK"; taskId: string }
  | { type: "RENAME_TASK"; title: string }
  | { type: "SET_FACT"; key: string; value: string }
  | { type: "ATTACH_RESULT_SET"; resultSetId: string }
  | { type: "REJECT_OPTION"; optionId: string }
  | { type: "APPLY_FILTER"; label: string }
  | { type: "COMPARE"; optionIds: string[] }
  | { type: "SELECT_OPTION"; optionId: string }
  | { type: "RECOMMEND"; optionIds: string[] }
  | { type: "SKIP_RECOMMENDATIONS" }
  | { type: "ADVANCE_STAGE"; stage: string }
  | { type: "REQUEST_PUBLICATION" }
  | { type: "APPROVE_PUBLICATION" }
  | { type: "SEND_OFFER"; amountMinor: number }
  | { type: "SEND_COUNTEROFFER"; amountMinor: number }
  | { type: "ACCEPT_TERMS" }
  | { type: "CLOSE_TASK"; outcome: "DONE" | "CANCELLED" };

export type TaskEventType = TaskEvent["type"];

/** The events the model may propose, with the capability each one stands for. */
export const TASK_ACTION_REGISTRY: Record<TaskEventType, { capability: string; requiresOwner: boolean }> = {
  OPEN_TASK: { capability: "conversation.openTask", requiresOwner: false },
  SWITCH_TASK: { capability: "conversation.switchTask", requiresOwner: false },
  RENAME_TASK: { capability: "conversation.renameTask", requiresOwner: false },
  SET_FACT: { capability: "conversation.setFact", requiresOwner: false },
  ATTACH_RESULT_SET: { capability: "conversation.attachResultSet", requiresOwner: false },
  REJECT_OPTION: { capability: "conversation.rejectOption", requiresOwner: false },
  APPLY_FILTER: { capability: "conversation.applyFilter", requiresOwner: false },
  COMPARE: { capability: "marketplace.compare", requiresOwner: false },
  SELECT_OPTION: { capability: "conversation.selectOption", requiresOwner: false },
  RECOMMEND: { capability: "conversation.recommend", requiresOwner: false },
  SKIP_RECOMMENDATIONS: { capability: "conversation.skipRecommendations", requiresOwner: false },
  ADVANCE_STAGE: { capability: "conversation.advanceStage", requiresOwner: false },
  REQUEST_PUBLICATION: { capability: "business.catalog.publishReview", requiresOwner: true },
  APPROVE_PUBLICATION: { capability: "business.catalog.publish", requiresOwner: true },
  SEND_OFFER: { capability: "negotiation.offer", requiresOwner: false },
  SEND_COUNTEROFFER: { capability: "negotiation.counter", requiresOwner: true },
  ACCEPT_TERMS: { capability: "negotiation.accept", requiresOwner: false },
  CLOSE_TASK: { capability: "conversation.closeTask", requiresOwner: false },
};

export type TaskEventOutcome =
  | { status: "APPLIED"; taskId: string; stage: string; seq: number }
  | { status: "REJECTED"; code: TaskRejectionCode; message: string };

export type TaskRejectionCode =
  | "UNREGISTERED_ACTION"
  | "NO_ACTIVE_TASK"
  | "TASK_NOT_FOUND"
  | "TASK_CLOSED"
  | "STAGE_NOT_ALLOWED"
  | "STAGE_SKIP"
  | "STAGE_BACKWARDS"
  | "MISSING_RESULTS"
  | "NOT_ENOUGH_TO_COMPARE"
  | "OWNER_REQUIRED"
  | "NOT_OWNER"
  | "NOT_PARTICIPANT"
  | "ROLE_NOT_ALLOWED"
  | "AMOUNT_INVALID"
  | "NO_OPEN_OFFER"
  | "ALREADY_COMPARED";

const reject = (code: TaskRejectionCode, message: string): TaskEventOutcome => ({ status: "REJECTED", code, message });

/**
 * Stages that no stage event may jump into. They are reached only by their own server-checked
 * event: an owner's review, a seller's counteroffer, an acceptance, or a publication.
 */
const GATED_STAGES = new Set<string>(["AWAITING_OWNER", "PUBLISHED", "COUNTEROFFER", "AGREEMENT"]);

export function emptyTaskSession(conversationId: string): TaskSessionState {
  return { version: TASK_SESSION_VERSION, conversationId, activeTaskId: null, seq: 0, tasks: [] };
}

export function activeTask(state: TaskSessionState): TaskRecord | null {
  if (!state.activeTaskId) return null;
  return state.tasks.find((task) => task.taskId === state.activeTaskId) ?? null;
}

export function stageIndex(task: TaskRecord): number {
  const pipeline: readonly string[] = TASK_PIPELINES[task.kind];
  return pipeline.indexOf(task.stage);
}

/** The person must be a participant of the task: a stranger can neither see nor change it. */
function participant(task: TaskRecord, actor: TaskActor): boolean {
  return task.participants.includes(actor.actorId);
}

function withTask(state: TaskSessionState, task: TaskRecord): TaskSessionState {
  return {
    ...state,
    seq: state.seq + 1,
    tasks: state.tasks.map((candidate) =>
      candidate.taskId === task.taskId ? { ...task, updatedAtSeq: state.seq + 1 } : candidate,
    ),
  };
}

const applied = (state: TaskSessionState, task: TaskRecord): TaskEventOutcome => ({
  status: "APPLIED",
  taskId: task.taskId,
  stage: task.stage,
  seq: state.seq,
});

/**
 * Applies one event. A rejected event returns the state unchanged, so the caller can persist
 * nothing and tell the person what the server did not do.
 *
 * The actor is trusted input from the server session. A model that proposes `APPROVE_PUBLICATION`
 * with a forged role still fails: the role and the ownership flag never come from the event.
 */
export function applyTaskEvent(
  state: TaskSessionState,
  event: TaskEvent,
  actor: TaskActor,
  context: TaskContext = {},
): { state: TaskSessionState; outcome: TaskEventOutcome } {
  if (!Object.prototype.hasOwnProperty.call(TASK_ACTION_REGISTRY, event.type)) {
    return { state, outcome: reject("UNREGISTERED_ACTION", "إجراء غير مسجل في محرّك المهام.") };
  }
  if (!actor.actorId) return { state, outcome: reject("ROLE_NOT_ALLOWED", "لا هوية موثّقة لهذا الإجراء.") };

  const meta = TASK_ACTION_REGISTRY[event.type];
  // A4: the registry's owner requirement is enforced here for every owner-only event.
  if (meta.requiresOwner && !(actor.role === "SELLER" && actor.ownsListing === true)) {
    return { state, outcome: reject("OWNER_REQUIRED", "هذا الإجراء يحتاج صاحب الإعلان الموثّق.") };
  }

  if (event.type === "OPEN_TASK") {
    if (event.kind === "SELLER_LISTING" && !(actor.role === "SELLER" && actor.ownsListing === true)) {
      return { state, outcome: reject("ROLE_NOT_ALLOWED", "إعلان البيع يُفتح من صاحب الإعلان.") };
    }
    if (event.kind === "NEGOTIATION" && actor.role !== "BUYER" && actor.role !== "SELLER") {
      return { state, outcome: reject("ROLE_NOT_ALLOWED", "التفاوض من أحد طرفَي العرض.") };
    }
    const taskId = newTaskId(state, event.kind, event.title);
    const listingOwner =
      event.kind === "SELLER_LISTING" ? actor.actorId : context.listingOwnerActorId?.trim() || undefined;
    const participants = [...new Set([actor.actorId, ...(listingOwner ? [listingOwner] : [])])];
    const task: TaskRecord = {
      taskId,
      kind: event.kind,
      title: event.title,
      stage: TASK_PIPELINES[event.kind][0],
      status: "ACTIVE",
      createdAtSeq: state.seq + 1,
      updatedAtSeq: state.seq + 1,
      ownerActorId: actor.actorId,
      participants,
      ...(listingOwner ? { listingOwnerActorId: listingOwner } : {}),
      resultSetIds: [],
      selectedIds: [],
      rejectedIds: [],
      facts: {
        ...(event.facts ?? {}),
        ...(listingOwner ? { listingOwnerActorId: listingOwner } : {}),
      },
      pendingOwnerApproval: false,
    };
    // The task this person left stays in the session with its own stage and facts.
    const tasks = state.tasks.map((candidate) =>
      candidate.status === "ACTIVE" ? { ...candidate, status: "BACKGROUND" as TaskStatus } : candidate,
    );
    const next: TaskSessionState = {
      ...state,
      seq: state.seq + 1,
      activeTaskId: taskId,
      tasks: [...tasks, task],
    };
    return { state: next, outcome: applied(next, task) };
  }

  if (event.type === "SWITCH_TASK") {
    const target = state.tasks.find((task) => task.taskId === event.taskId);
    if (!target) return { state, outcome: reject("TASK_NOT_FOUND", "لا توجد مهمة بهذا المعرّف.") };
    if (!participant(target, actor)) {
      return { state, outcome: reject("NOT_PARTICIPANT", "هذه المهمة ليست لك.") };
    }
    if (target.status === "CANCELLED") return { state, outcome: reject("TASK_CLOSED", "هذه المهمة ملغاة.") };
    const tasks = state.tasks.map((task) => {
      if (task.taskId === target.taskId) return { ...task, status: "ACTIVE" as TaskStatus, updatedAtSeq: state.seq + 1 };
      if (task.status === "ACTIVE") return { ...task, status: "BACKGROUND" as TaskStatus };
      return task;
    });
    const next: TaskSessionState = { ...state, seq: state.seq + 1, activeTaskId: target.taskId, tasks };
    return { state: next, outcome: applied(next, activeTask(next)!) };
  }

  const task = activeTask(state);
  if (!task) return { state, outcome: reject("NO_ACTIVE_TASK", "لا توجد مهمة نشطة.") };
  if (!participant(task, actor)) {
    return { state, outcome: reject("NOT_PARTICIPANT", "هذه المهمة ليست لك.") };
  }
  if (task.status === "CANCELLED" || task.status === "DONE")
    return { state, outcome: reject("TASK_CLOSED", "هذه المهمة مغلقة؛ افتح مهمة جديدة.") };
  const pipeline: readonly string[] = TASK_PIPELINES[task.kind];
  const position = pipeline.indexOf(task.stage);

  switch (event.type) {
    case "RENAME_TASK": {
      if (!event.title.trim()) return { state, outcome: reject("STAGE_NOT_ALLOWED", "العنوان مطلوب.") };
      const next = withTask(state, { ...task, title: event.title.trim() });
      return { state: next, outcome: applied(next, activeTask(next)!) };
    }
    case "SET_FACT": {
      if (!event.key.trim()) return { state, outcome: reject("STAGE_NOT_ALLOWED", "المفتاح مطلوب.") };
      const next = withTask(state, { ...task, facts: { ...task.facts, [event.key]: event.value } });
      return { state: next, outcome: applied(next, activeTask(next)!) };
    }
    case "ATTACH_RESULT_SET": {
      if (task.resultSetIds.includes(event.resultSetId)) {
        return { state, outcome: applied(state, task) };
      }
      const next = withTask(state, { ...task, resultSetIds: [...task.resultSetIds, event.resultSetId] });
      return { state: next, outcome: applied(next, activeTask(next)!) };
    }
    case "REJECT_OPTION": {
      const rejectedIds = task.rejectedIds.includes(event.optionId)
        ? task.rejectedIds
        : [...task.rejectedIds, event.optionId];
      const selectedIds = task.selectedIds.filter((id) => id !== event.optionId);
      const next = withTask(state, { ...task, rejectedIds, selectedIds });
      return { state: next, outcome: applied(next, activeTask(next)!) };
    }
    case "APPLY_FILTER": {
      if (task.kind !== "SEARCH") return { state, outcome: reject("STAGE_NOT_ALLOWED", "التصفية تخص البحث فقط.") };
      if (task.resultSetIds.length === 0)
        return { state, outcome: reject("MISSING_RESULTS", "لا توجد نتائج مسجّلة لتصفيتها.") };
      if (position > pipeline.indexOf("FILTER"))
        return { state, outcome: reject("STAGE_BACKWARDS", "لا تعود المهمة إلى مرحلة سابقة.") };
      const filters = task.facts.filters ? `${task.facts.filters} • ${event.label}` : event.label;
      const next = withTask(state, {
        ...task,
        stage: "FILTER",
        facts: { ...task.facts, filters },
      });
      return { state: next, outcome: applied(next, activeTask(next)!) };
    }
    case "COMPARE": {
      if (task.kind !== "SEARCH") return { state, outcome: reject("STAGE_NOT_ALLOWED", "المقارنة تخص البحث فقط.") };
      if (task.stage === "COMPARE") return { state, outcome: reject("ALREADY_COMPARED", "المقارنة معروضة بالفعل.") };
      if (task.resultSetIds.length === 0)
        return { state, outcome: reject("MISSING_RESULTS", "لا توجد نتائج مسجّلة للمقارنة.") };
      const unique = [...new Set(event.optionIds)].filter((id) => !task.rejectedIds.includes(id));
      if (unique.length < 2 || unique.length > 6)
        return { state, outcome: reject("NOT_ENOUGH_TO_COMPARE", "المقارنة تحتاج عرضين إلى ستة عروض.") };
      const next = withTask(state, {
        ...task,
        stage: "COMPARE",
        facts: { ...task.facts, comparedIds: unique.join(",") },
      });
      return { state: next, outcome: applied(next, activeTask(next)!) };
    }
    case "SELECT_OPTION": {
      if (task.kind !== "PRODUCT_SELECTION")
        return { state, outcome: reject("STAGE_NOT_ALLOWED", "الاختيار يخص مهمة المنتج.") };
      if (task.stage === "RECOMMENDED")
        return { state, outcome: reject("STAGE_BACKWARDS", "العرض أصبح نهائيًا في هذه المهمة.") };
      const selectedIds = task.selectedIds.includes(event.optionId)
        ? task.selectedIds
        : [...task.selectedIds, event.optionId];
      const next = withTask(state, { ...task, stage: "SELECTED", selectedIds });
      return { state: next, outcome: applied(next, activeTask(next)!) };
    }
    case "RECOMMEND": {
      if (task.kind !== "PRODUCT_SELECTION")
        return { state, outcome: reject("STAGE_NOT_ALLOWED", "الاقتراحات تخص مهمة المنتج.") };
      if (task.stage !== "SELECTED")
        return { state, outcome: reject("STAGE_NOT_ALLOWED", "الاقتراحات تأتي بعد اختيار المنتج.") };
      const options = event.optionIds.filter(
        (id) => !task.selectedIds.includes(id) && !task.rejectedIds.includes(id),
      );
      const next = withTask(state, {
        ...task,
        stage: "RECOMMENDED",
        facts: { ...task.facts, recommendationIds: options.slice(0, 4).join(",") },
      });
      return { state: next, outcome: applied(next, activeTask(next)!) };
    }
    case "SKIP_RECOMMENDATIONS": {
      if (task.stage !== "SELECTED")
        return { state, outcome: reject("STAGE_NOT_ALLOWED", "لا توجد اقتراحات لتخطيها الآن.") };
      const next = withTask(state, { ...task, stage: "RECOMMENDED", facts: { ...task.facts, recommendationIds: "" } });
      return { state: next, outcome: applied(next, activeTask(next)!) };
    }
    case "ADVANCE_STAGE": {
      if (!pipeline.includes(event.stage))
        return { state, outcome: reject("STAGE_NOT_ALLOWED", "المرحلة غير معروفة لهذه المهمة.") };
      if (GATED_STAGES.has(event.stage))
        return { state, outcome: reject("STAGE_NOT_ALLOWED", "هذه المرحلة تحتاج حدثها الخاص لا التقدّم المباشر.") };
      // A listing task is advanced only by its verified owner.
      if (task.kind === "SELLER_LISTING" && actor.actorId !== task.ownerActorId)
        return { state, outcome: reject("NOT_OWNER", "هذا الإعلان ليس لك.") };
      const target = pipeline.indexOf(event.stage);
      if (target < position) return { state, outcome: reject("STAGE_BACKWARDS", "لا تعود المهمة إلى مرحلة سابقة.") };
      if (target > position + 1) return { state, outcome: reject("STAGE_SKIP", "تُتجاوز المراحل واحدة واحدة.") };
      if (target === position) return { state, outcome: applied(state, task) };
      const next = withTask(state, {
        ...task,
        stage: event.stage,
        pendingOwnerApproval: task.pendingOwnerApproval || event.stage === "AWAITING_OWNER",
      });
      return { state: next, outcome: applied(next, activeTask(next)!) };
    }
    case "REQUEST_PUBLICATION": {
      if (task.kind !== "SELLER_LISTING")
        return { state, outcome: reject("STAGE_NOT_ALLOWED", "طلب النشر يخص إعلان البائع.") };
      // A1: review opens from PREVIEW only; onboarding and draft cannot jump to the owner.
      if (task.stage !== "PREVIEW")
        return { state, outcome: reject("STAGE_NOT_ALLOWED", "طلب المراجعة يأتي بعد المعاينة.") };
      if (actor.actorId !== task.ownerActorId || task.listingOwnerActorId !== actor.actorId)
        return { state, outcome: reject("NOT_OWNER", "هذا الإعلان ليس لك.") };
      const next = withTask(state, {
        ...task,
        stage: "AWAITING_OWNER",
        pendingOwnerApproval: true,
        facts: { ...task.facts, ownerActorId: actor.actorId },
      });
      return { state: next, outcome: applied(next, activeTask(next)!) };
    }
    case "APPROVE_PUBLICATION": {
      if (task.kind !== "SELLER_LISTING")
        return { state, outcome: reject("STAGE_NOT_ALLOWED", "الموافقة على النشر تخص إعلان البائع.") };
      if (task.stage !== "AWAITING_OWNER" || !task.pendingOwnerApproval)
        return { state, outcome: reject("STAGE_NOT_ALLOWED", "لا يوجد طلب نشر بانتظار موافقتك.") };
      if (actor.role !== "SELLER") return { state, outcome: reject("OWNER_REQUIRED", "الموافقة تكون من صاحب الإعلان.") };
      if (!task.facts.ownerActorId || task.facts.ownerActorId !== actor.actorId)
        return { state, outcome: reject("NOT_OWNER", "هذا الإعلان ليس لك.") };
      const next = withTask(state, { ...task, stage: "PUBLISHED", pendingOwnerApproval: false });
      return { state: next, outcome: applied(next, activeTask(next)!) };
    }
    case "SEND_OFFER": {
      if (task.kind !== "NEGOTIATION") return { state, outcome: reject("STAGE_NOT_ALLOWED", "العرض يخص مهمة التفاوض.") };
      if (actor.role !== "BUYER") return { state, outcome: reject("ROLE_NOT_ALLOWED", "العرض الأول من المشتري.") };
      if (task.ownerActorId !== actor.actorId)
        return { state, outcome: reject("NOT_OWNER", "العرض الأول من المشتري صاحب الاستفسار.") };
      if (!Number.isInteger(event.amountMinor) || event.amountMinor <= 0)
        return { state, outcome: reject("AMOUNT_INVALID", "قيمة العرض غير صالحة.") };
      if (task.stage !== "INQUIRY" && task.stage !== "OFFER")
        return { state, outcome: reject("STAGE_NOT_ALLOWED", "لا يمكن إرسال العرض في هذه المرحلة.") };
      const next = withTask(state, {
        ...task,
        stage: "OFFER",
        pendingOwnerApproval: false,
        facts: { ...task.facts, offerMinor: String(event.amountMinor), offerBy: actor.actorId, openOfferBy: "BUYER" },
      });
      return { state: next, outcome: applied(next, activeTask(next)!) };
    }
    case "SEND_COUNTEROFFER": {
      if (task.kind !== "NEGOTIATION") return { state, outcome: reject("STAGE_NOT_ALLOWED", "المضادّة تخص مهمة التفاوض.") };
      if (task.stage !== "OFFER" || task.facts.openOfferBy !== "BUYER")
        return { state, outcome: reject("NO_OPEN_OFFER", "لا يوجد عرض مفتوح للمضادّة.") };
      if (actor.role !== "SELLER") return { state, outcome: reject("ROLE_NOT_ALLOWED", "المضادّة من البائع.") };
      if (!task.listingOwnerActorId || task.listingOwnerActorId !== actor.actorId)
        return { state, outcome: reject("NOT_OWNER", "المضادّة من صاحب الإعلان الموثّق.") };
      if (!Number.isInteger(event.amountMinor) || event.amountMinor <= 0)
        return { state, outcome: reject("AMOUNT_INVALID", "قيمة المضادّة غير صالحة.") };
      const next = withTask(state, {
        ...task,
        stage: "COUNTEROFFER",
        facts: { ...task.facts, counterMinor: String(event.amountMinor), counterBy: actor.actorId, openOfferBy: "SELLER" },
      });
      return { state: next, outcome: applied(next, activeTask(next)!) };
    }
    case "ACCEPT_TERMS": {
      if (task.kind !== "NEGOTIATION") return { state, outcome: reject("STAGE_NOT_ALLOWED", "الموافقة تخص مهمة التفاوض.") };
      if (!task.facts.openOfferBy) return { state, outcome: reject("NO_OPEN_OFFER", "لا يوجد عرض مفتوح للموافقة.") };
      // A2: at OFFER the verified seller may accept the buyer's original offer directly.
      if (task.stage === "OFFER" && task.facts.openOfferBy === "BUYER") {
        if (actor.role !== "SELLER") return { state, outcome: reject("ROLE_NOT_ALLOWED", "القبول المباشر من البائع.") };
        if (!task.listingOwnerActorId || task.listingOwnerActorId !== actor.actorId)
          return { state, outcome: reject("NOT_OWNER", "القبول من صاحب الإعلان الموثّق.") };
        const next = withTask(state, {
          ...task,
          stage: "AGREEMENT",
          status: "DONE",
          facts: { ...task.facts, agreedMinor: task.facts.offerMinor!, openOfferBy: "" },
        });
        return { state: next, outcome: applied(next, activeTask(next)!) };
      }
      if (task.stage !== "COUNTEROFFER" || task.facts.openOfferBy !== "SELLER")
        return { state, outcome: reject("NO_OPEN_OFFER", "لا يوجد عرض مفتوح من البائع للموافقة.") };
      // The buyer accepts the seller's counteroffer; the seller cannot accept their own offer.
      if (actor.role !== "BUYER") return { state, outcome: reject("ROLE_NOT_ALLOWED", "الطرف الآخر هو من يوافق على العرض المفتوح.") };
      if (task.ownerActorId !== actor.actorId)
        return { state, outcome: reject("NOT_OWNER", "القبول من المشتري صاحب الاستفسار.") };
      const next = withTask(state, {
        ...task,
        stage: "AGREEMENT",
        status: "DONE",
        facts: { ...task.facts, agreedMinor: task.facts.counterMinor!, openOfferBy: "" },
      });
      return { state: next, outcome: applied(next, activeTask(next)!) };
    }
    case "CLOSE_TASK": {
      const next = withTask(state, { ...task, status: event.outcome });
      return { state: next, outcome: applied(next, activeTask(next)!) };
    }
    default:
      return { state, outcome: reject("UNREGISTERED_ACTION", "إجراء غير مسجل في محرّك المهام.") };
  }
}

/**
 * Runs a sequence of events for one authenticated actor. The first rejection stops the run: a
 * caller never sees a partially applied plan, and nothing after the rejected step is persisted.
 */
export function runTaskEvents(
  state: TaskSessionState,
  events: readonly TaskEvent[],
  actor: TaskActor,
  context: TaskContext = {},
): { state: TaskSessionState; outcomes: TaskEventOutcome[] } {
  let current = state;
  const outcomes: TaskEventOutcome[] = [];
  for (const event of events) {
    const result = applyTaskEvent(current, event, actor, context);
    outcomes.push(result.outcome);
    current = result.state;
    if (result.outcome.status === "REJECTED") break;
  }
  return { state: current, outcomes };
}

/** What a card needs to know about its task: a stable id, the stage, and whether it waits. */
export type TaskCardContext = {
  taskId: string;
  taskKind: TaskKind;
  stage: string;
  stageIndex: number;
  stageCount: number;
  pendingOwnerApproval: boolean;
};

export function taskCardContext(state: TaskSessionState): TaskCardContext | null {
  const task = activeTask(state);
  if (!task) return null;
  const pipeline: readonly string[] = TASK_PIPELINES[task.kind];
  return {
    taskId: task.taskId,
    taskKind: task.kind,
    stage: task.stage,
    stageIndex: pipeline.indexOf(task.stage),
    stageCount: pipeline.length,
    pendingOwnerApproval: task.pendingOwnerApproval,
  };
}

/** Serialised form stored with the assistant message that produced the card (jsonb-safe). */
export type StoredTaskSession = {
  version: number;
  conversationId: string;
  activeTaskId: string | null;
  seq: number;
  tasks: TaskRecord[];
};

export function serializeTaskSession(state: TaskSessionState): StoredTaskSession {
  return {
    version: state.version,
    conversationId: state.conversationId,
    activeTaskId: state.activeTaskId,
    seq: state.seq,
    tasks: state.tasks.map((task) => ({
      ...task,
      participants: [...task.participants],
      resultSetIds: [...task.resultSetIds],
      selectedIds: [...task.selectedIds],
      rejectedIds: [...task.rejectedIds],
      facts: { ...task.facts },
    })),
  };
}

const isString = (value: unknown): value is string => typeof value === "string" && value.length > 0;

function parseTask(value: unknown): TaskRecord | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (!isString(raw.taskId) || !isString(raw.title) || !isString(raw.stage)) return null;
  if (!TASK_KINDS.includes(raw.kind as TaskKind)) return null;
  if (!TASK_STATUSES.includes(raw.status as TaskStatus)) return null;
  const pipeline: readonly string[] = TASK_PIPELINES[raw.kind as TaskKind];
  if (!pipeline.includes(raw.stage)) return null;
  // A stored task without its opener cannot be authorised; refuse it instead of half-reading it.
  if (!isString(raw.ownerActorId)) return null;
  const stringList = (input: unknown): string[] =>
    Array.isArray(input) ? input.filter((item): item is string => typeof item === "string") : [];
  const participants = [...new Set([raw.ownerActorId, ...stringList(raw.participants)])];
  const owner = isString(raw.listingOwnerActorId) ? raw.listingOwnerActorId : undefined;
  const facts = raw.facts && typeof raw.facts === "object" && !Array.isArray(raw.facts)
    ? Object.fromEntries(
        Object.entries(raw.facts as Record<string, unknown>).filter(
          (entry): entry is [string, string] => typeof entry[1] === "string",
        ),
      )
    : {};
  return {
    taskId: raw.taskId,
    kind: raw.kind as TaskKind,
    title: raw.title,
    stage: raw.stage,
    status: raw.status as TaskStatus,
    createdAtSeq: typeof raw.createdAtSeq === "number" ? raw.createdAtSeq : 0,
    updatedAtSeq: typeof raw.updatedAtSeq === "number" ? raw.updatedAtSeq : 0,
    ownerActorId: raw.ownerActorId,
    participants,
    ...(owner ? { listingOwnerActorId: owner } : {}),
    resultSetIds: stringList(raw.resultSetIds),
    selectedIds: stringList(raw.selectedIds),
    rejectedIds: stringList(raw.rejectedIds),
    facts,
    pendingOwnerApproval: raw.pendingOwnerApproval === true,
  };
}

/** Strict read of a stored snapshot. Unknown or newer versions are refused, never half-read. */
export function parseTaskSession(value: unknown): TaskSessionState | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (raw.version !== TASK_SESSION_VERSION) return null;
  if (!isString(raw.conversationId) || !Array.isArray(raw.tasks)) return null;
  const tasks = raw.tasks.map(parseTask).filter((task): task is TaskRecord => task !== null);
  if (tasks.length !== raw.tasks.length) return null;
  const activeId = isString(raw.activeTaskId) ? raw.activeTaskId : null;
  if (activeId && !tasks.some((task) => task.taskId === activeId)) return null;
  return {
    version: TASK_SESSION_VERSION,
    conversationId: raw.conversationId,
    activeTaskId: activeId,
    seq: typeof raw.seq === "number" && raw.seq >= 0 ? raw.seq : 0,
    tasks,
  };
}

/** Deterministic ids keep tests and stored snapshots readable; the caller may supply its own. */
function newTaskId(state: TaskSessionState, kind: TaskKind, title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24) || "task";
  return `task-${kind.toLowerCase()}-${slug}-${state.seq + 1}`;
}
