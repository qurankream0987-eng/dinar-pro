/**
 * Pure Deterministic Composition Reducer (SS03 / SS04 / SS06).
 *
 * Inspired by XState / Medusa composable slot state machines:
 * - Supports partial single-slot updates (e.g. "غيّر اللحم إلى دجاج" or "استبدل الجاكيت")
 *   while mathematically preserving every unrelated slot, modifier, and quantity.
 * - Never computes authoritative prices; only manages typed selection IDs and signals
 *   when a server requote is required (`CL-SS-01` / `CL-SS-02` / `CL-SS-04`).
 */

export interface CompositionSlotOption {
  id: string;
  label: string;
  available: boolean;
  /** Optional server-formatted price/delta label (display only). */
  priceLabel?: string;
}

export interface CompositionSlot {
  slotId: string;
  label: string;
  required: boolean;
  multi?: boolean;
  options: readonly CompositionSlotOption[];
}

export interface CompositionState {
  cardId: string;
  revision: number;
  /** Map of slotId -> array of selected option IDs. */
  selectedBySlot: Record<string, string[]>;
  quantity: number;
  lastError?: string | null;
}

export type CompositionAction =
  | { type: "PATCH_SLOT"; slotId: string; optionId: string }
  | { type: "TOGGLE_MODIFIER"; slotId: string; optionId: string }
  | { type: "SET_QUANTITY"; quantity: number }
  | { type: "RESET_ERROR" };

export function createInitialCompositionState(
  cardId: string,
  revision: number,
  slots: readonly CompositionSlot[],
  initialSelected?: Record<string, string[]>,
  quantity = 1,
): CompositionState {
  const selectedBySlot: Record<string, string[]> = {};
  for (const slot of slots) {
    const seeded = initialSelected?.[slot.slotId];
    if (seeded && seeded.length > 0) {
      selectedBySlot[slot.slotId] = seeded.filter((id) =>
        slot.options.some((o) => o.id === id && o.available),
      );
    } else if (slot.required && !slot.multi) {
      const firstAvail = slot.options.find((o) => o.available);
      selectedBySlot[slot.slotId] = firstAvail ? [firstAvail.id] : [];
    } else {
      selectedBySlot[slot.slotId] = [];
    }
  }
  return {
    cardId,
    revision,
    selectedBySlot,
    quantity: Math.max(1, Math.min(99, quantity)),
    lastError: null,
  };
}

export function reduceComposition(
  state: CompositionState,
  action: CompositionAction,
  slots: readonly CompositionSlot[],
): CompositionState {
  switch (action.type) {
    case "PATCH_SLOT": {
      const slot = slots.find((s) => s.slotId === action.slotId);
      if (!slot) return { ...state, lastError: "العنصر المطلوب غير موجود في هذا المتجر." };
      const opt = slot.options.find((o) => o.id === action.optionId);
      if (!opt) return { ...state, lastError: "الخيار المطلوب غير مدرج في قائمة المتجر." };
      if (!opt.available) {
        return {
          ...state,
          lastError: `«${opt.label}» غير متاح حالياً لدى المتجر؛ بقيت اختياراتك الأخرى محفوظة.`,
        };
      }
      return {
        ...state,
        selectedBySlot: {
          ...state.selectedBySlot,
          [action.slotId]: [opt.id],
        },
        lastError: null,
      };
    }

    case "TOGGLE_MODIFIER": {
      const slot = slots.find((s) => s.slotId === action.slotId);
      if (!slot) return state;
      const opt = slot.options.find((o) => o.id === action.optionId);
      if (!opt || !opt.available) {
        return {
          ...state,
          lastError: opt
            ? `«${opt.label}» غير متاح حالياً لدى المتجر.`
            : "الإضافة المطلوبة غير متوفرة.",
        };
      }
      const current = state.selectedBySlot[action.slotId] ?? [];
      const exists = current.includes(opt.id);
      const nextIds = exists ? current.filter((id) => id !== opt.id) : [...current, opt.id];
      return {
        ...state,
        selectedBySlot: {
          ...state.selectedBySlot,
          [action.slotId]: nextIds,
        },
        lastError: null,
      };
    }

    case "SET_QUANTITY": {
      const qty = Math.max(1, Math.min(99, Math.trunc(action.quantity)));
      return { ...state, quantity: qty, lastError: null };
    }

    case "RESET_ERROR":
      return { ...state, lastError: null };
  }
}
