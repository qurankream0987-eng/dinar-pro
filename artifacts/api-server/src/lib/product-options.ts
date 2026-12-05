/**
 * Product options — server authority (docs/smart-card-engine/STAGE-1B-DESIGN-AR.md §10).
 *
 * - The seller's definition lives in `offers.data.options` (contract: @workspace/api-zod/product-options).
 * - `priceSelection` is the ONE pricing function for a chosen set of values. The card quote, the cart
 *   line, the cart total and checkout all call it on the listing's current stored state; the browser
 *   sends value ids only and never a price.
 * - Unit price = the listing's own price + the chosen values' differences (integers, never negative).
 * - Value ids are stable. A value the seller removes while a cart still holds it is kept as
 *   unavailable (never silently re-priced or re-labelled); paid orders keep their own snapshot.
 * - Switch DINAR_PRODUCT_OPTIONS: on outside production, off in production unless set to "true"
 *   (owner decision). Off means options are ignored, not accepted, and not defined.
 */
import { createHash, randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { cartItems, db, offers } from "@workspace/db";
import {
  ListingOptions,
  ListingOptionsInput,
  OptionSelection,
  type ListingOptionGroup,
  type SelectedOption,
} from "@workspace/api-zod/product-options";

export function productOptionsEnabled(env: NodeJS.ProcessEnv = process.env) {
  if (env.DINAR_PRODUCT_OPTIONS === "true") return true;
  if (env.DINAR_PRODUCT_OPTIONS === "false") return false;
  return env.NODE_ENV !== "production";
}

/** The listing's stored options with at least one group, or undefined (also when the switch is off). */
export function listingOptionsOf(data: unknown, env: NodeJS.ProcessEnv = process.env): ListingOptions | undefined {
  if (!productOptionsEnabled(env)) return undefined;
  const raw = (data as { options?: unknown } | null | undefined)?.options;
  if (raw === undefined || raw === null) return undefined;
  const parsed = ListingOptions.safeParse(raw);
  return parsed.success && parsed.data.groups.length ? parsed.data : undefined;
}

/** A group the buyer can act on: at least one value is available. */
export const offeredGroups = (options: ListingOptions | undefined) => (options?.groups ?? []).filter((group) => group.values.some((value) => value.available));

/** Stable fingerprint of a selection ('' = no options). Order-independent. */
export function selectionKeyOf(ids: readonly string[]): string {
  if (!ids.length) return "";
  return createHash("sha256").update([...new Set(ids)].sort().join(",")).digest("hex");
}

/** Normalises what a client sent as a selection: unique, sorted, valid ids — or throws 400. */
export function normalizeSelection(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  const parsed = OptionSelection.safeParse(raw);
  if (!parsed.success) throw Object.assign(new Error("الخيارات المختارة غير صالحة"), { status: 400, code: "OPTION_SELECTION_INVALID", expose: true });
  return [...new Set(parsed.data)].sort();
}

export type SelectionIssueCode = "OPTIONS_DISABLED" | "UNKNOWN_VALUE" | "VALUE_UNAVAILABLE" | "MISSING_REQUIRED" | "TOO_FEW" | "TOO_MANY";
export type PricedSelection =
  | { ok: true; unitMinor: number; baseMinor: number; deltaMinor: number; key: string; selection: string[]; options: SelectedOption[] }
  | { ok: false; code: SelectionIssueCode; message: string; groupId?: string; key: string; selection: string[] };

const ISSUE: Record<SelectionIssueCode, (group?: ListingOptionGroup) => string> = {
  OPTIONS_DISABLED: () => "خيارات المنتجات غير متاحة حاليًا",
  UNKNOWN_VALUE: () => "أحد الخيارات المختارة لم يعد موجودًا في هذا المنتج؛ اختر من جديد",
  VALUE_UNAVAILABLE: (group) => `الخيار المختار في «${group?.label ?? "الخيارات"}» غير متوفر الآن؛ اختر غيره`,
  MISSING_REQUIRED: (group) => `اختر ${group?.label ?? "الخيار المطلوب"} أولًا`,
  TOO_FEW: (group) => `اختر ${group?.min ?? 1} على الأقل من «${group?.label ?? "الخيارات"}»`,
  TOO_MANY: (group) => `يمكن اختيار ${group?.max ?? 1} كحد أقصى من «${group?.label ?? "الخيارات"}»`,
};

/**
 * The single pricing authority for a selection on one listing. Pure: the caller passes the listing's
 * CURRENT stored options and price. Refuses unknown ids (including another listing's), unavailable
 * values, a missing required group and min/max violations. Never reads a client price.
 */
export function priceSelection(options: ListingOptions | undefined, baseMinor: number, rawIds: readonly string[]): PricedSelection {
  const selection = [...new Set(rawIds)].sort();
  const key = selectionKeyOf(selection);
  const bad = (code: SelectionIssueCode, group?: ListingOptionGroup): PricedSelection => ({ ok: false, code, message: ISSUE[code](group), ...(group ? { groupId: group.id } : {}), key, selection });
  if (!options) return selection.length ? bad(productOptionsEnabled() ? "UNKNOWN_VALUE" : "OPTIONS_DISABLED") : { ok: true, unitMinor: baseMinor, baseMinor, deltaMinor: 0, key, selection, options: [] };
  const owner = new Map<string, { group: ListingOptionGroup; value: ListingOptionGroup["values"][number] }>();
  for (const group of options.groups) for (const value of group.values) owner.set(value.id, { group, value });
  for (const id of selection) if (!owner.has(id)) return bad("UNKNOWN_VALUE");
  const chosen: SelectedOption[] = [];
  let deltaMinor = 0;
  for (const group of options.groups) {
    const picked = group.values.filter((value) => selection.includes(value.id));
    const unavailable = picked.find((value) => !value.available);
    if (unavailable) return bad("VALUE_UNAVAILABLE", group);
    // A group with no value left to choose cannot be required of the buyer (the listing shows it as sold out).
    const choosable = group.values.some((value) => value.available);
    if (group.required && !picked.length) return bad(choosable ? "MISSING_REQUIRED" : "VALUE_UNAVAILABLE", group);
    if (picked.length > group.max) return bad("TOO_MANY", group);
    if (picked.length && picked.length < group.min) return bad("TOO_FEW", group);
    for (const value of picked) {
      deltaMinor += value.deltaMinor;
      chosen.push({ groupId: group.id, groupLabel: group.label, valueId: value.id, valueLabel: value.label, deltaMinor: value.deltaMinor });
    }
  }
  const unitMinor = baseMinor + deltaMinor;
  if (!Number.isSafeInteger(unitMinor) || unitMinor > 2_000_000_000) return bad("TOO_MANY");
  return { ok: true, unitMinor, baseMinor, deltaMinor, key, selection, options: chosen };
}

/** Whether a listing needs a choice before it can be bought (some required group). */
export const requiresChoice = (options: ListingOptions | undefined) => offeredGroups(options).some((group) => group.required);

// ─── Seller definition ──────────────────────────────────────────────────────────────────────────

const newId = (prefix: string) => `${prefix}${randomBytes(6).toString("hex")}`;

/**
 * Seller input → stored definition. Existing ids are kept (they must belong to this listing); new
 * groups/values get server ids. A previous value that a cart still references and the seller left
 * out is kept as unavailable, so that cart line shows "not available" instead of vanishing.
 */
export function buildListingOptions(input: ListingOptionsInput, previous: ListingOptions | undefined, referenced: ReadonlySet<string>): ListingOptions {
  const known = new Set((previous?.groups ?? []).flatMap((group) => [group.id, ...group.values.map((value) => value.id)]));
  const seenIds = new Set<string>();
  const take = (id: string | undefined, prefix: string) => {
    if (id !== undefined && !known.has(id)) throw Object.assign(new Error("معرّف خيار غير معروف لهذا المنتج"), { status: 400, code: "OPTION_ID_UNKNOWN", expose: true });
    const value = id ?? newId(prefix);
    if (seenIds.has(value)) throw Object.assign(new Error("معرّف خيار مكرر"), { status: 400, code: "OPTION_ID_DUPLICATE", expose: true });
    seenIds.add(value);
    return value;
  };
  const groups: ListingOptionGroup[] = input.groups.map((group) => {
    const single = group.selection === "SINGLE";
    const values = group.values.map((value) => ({ ...value, id: take(value.id, "v"), available: value.available ?? true }));
    const min = single ? (group.required ? 1 : 0) : (group.min ?? (group.required ? 1 : 0));
    const max = single ? 1 : (group.max ?? values.length);
    return { id: take(group.id, "g"), kind: group.kind, label: group.label, selection: group.selection, required: group.required, min, max, values };
  });
  // Keep values that carts still reference (as unavailable) — in their group when the group stays.
  for (const old of previous?.groups ?? []) {
    const kept = old.values.filter((value) => referenced.has(value.id) && !seenIds.has(value.id)).map((value) => ({ ...value, available: false }));
    if (!kept.length) continue;
    const current = groups.find((group) => group.id === old.id);
    if (current) current.values.push(...kept.slice(0, Math.max(0, 24 - current.values.length)));
    else if (!seenIds.has(old.id)) groups.push({ ...old, required: false, min: 0, max: old.selection === "SINGLE" ? 1 : Math.max(1, Math.min(old.max, kept.length)), values: kept });
  }
  const parsed = ListingOptions.safeParse({ version: 1, groups: groups.slice(0, 8) });
  if (!parsed.success) throw Object.assign(new Error(`خيارات غير صالحة: ${parsed.error.issues[0]?.message ?? ""}`), { status: 400, code: "OPTIONS_INVALID", expose: true });
  return parsed.data;
}

/** Owner-only write of a listing's options, under the listing row lock (serialised with checkout). */
export async function setListingOptions(input: { listingId: string; ownerId: string; marketId: string; options: unknown }, tx: any = db) {
  if (!productOptionsEnabled()) throw Object.assign(new Error("خيارات المنتجات غير متاحة حاليًا"), { status: 409, code: "OPTIONS_DISABLED", expose: true });
  const body = ListingOptionsInput.parse(input.options);
  const run = async (t: any) => {
    const [row] = await t.select().from(offers).where(eq(offers.id, input.listingId)).for("update");
    if (!row || row.sellerId !== input.ownerId || row.marketId !== input.marketId) throw Object.assign(new Error("العرض غير موجود"), { status: 404 });
    if (!["PUBLISHED", "PAUSED", "DRAFT"].includes(row.status)) throw Object.assign(new Error("لا يمكن إدارة العرض في حالته الحالية"), { status: 409 });
    const previous = ListingOptions.safeParse(row.data?.options);
    const lines: { selection: string[] }[] = await t.select({ selection: cartItems.selection }).from(cartItems).where(eq(cartItems.offerId, row.id));
    const referenced = new Set(lines.flatMap((line) => line.selection ?? []));
    const next = buildListingOptions(body, previous.success ? previous.data : undefined, referenced);
    const { options: _drop, ...rest } = (row.data ?? {}) as Record<string, unknown>;
    const data = next.groups.length ? { ...rest, options: next } : rest;
    const [updated] = await t
      .update(offers)
      .set({ data, updatedAt: new Date(Math.max(Date.now(), row.updatedAt.getTime() + 1)) })
      .where(eq(offers.id, row.id))
      .returning();
    return { listingId: updated.id, options: next.groups.length ? next : null, updatedAt: updated.updatedAt.toISOString() };
  };
  return tx === db ? db.transaction(run) : run(tx);
}
