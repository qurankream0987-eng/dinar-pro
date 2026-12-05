/**
 * Product options (smart card engine stage 1B, docs/smart-card-engine/STAGE-1B-DESIGN-AR.md §10).
 *
 * The seller's option definition for one listing, stored in `offers.data.options`. One flexible
 * shape for every category: a burger's size and add-ons, a garment's size and colour, a phone's
 * capacity, a sofa's material — each is a group of values with an integer price difference (≥ 0)
 * over the listing's own price and an availability switch the seller controls.
 *
 * This contract only describes data. Prices are computed on the server (`priceSelection`), never
 * in the browser; the buyer sends value ids only.
 */
import { z } from "zod";

/**
 * `kind` is a presentation hint, never a closed list of what a seller may define: a group's own
 * `label` is authoritative. `CUSTOM` is a group the seller named in their own words (flavour,
 * weight, warranty, model compatibility…), so no new code is needed for a new kind of option.
 */
export const OPTION_GROUP_KINDS = ["SIZE", "COLOR", "VARIANT", "CAPACITY", "MATERIAL", "DIMENSION", "ADDON", "CUSTOM"] as const;
export const MAX_OPTION_GROUPS = 8;
export const MAX_OPTION_VALUES = 24;
/** Upper bound of one value's price difference, in minor units (keeps every sum a safe integer). */
export const MAX_OPTION_DELTA_MINOR = 100_000_000;
export const MAX_SELECTED_VALUES = 64;

export const OptionId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
const label = (max: number) => z.string().trim().min(1).max(max);

export const ListingOptionValue = z
  .object({
    id: OptionId,
    label: label(60),
    colorHex: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    imageUrl: z.string().max(1000).regex(/^(?:https:\/\/|\/)[^\s"'<>]+$/).optional(),
    deltaMinor: z.number().int().min(0).max(MAX_OPTION_DELTA_MINOR),
    available: z.boolean(),
  })
  .strict();

export const ListingOptionGroup = z
  .object({
    id: OptionId,
    kind: z.enum(OPTION_GROUP_KINDS),
    label: label(40),
    selection: z.enum(["SINGLE", "MULTI"]),
    required: z.boolean(),
    min: z.number().int().min(0).max(MAX_OPTION_VALUES),
    max: z.number().int().min(1).max(MAX_OPTION_VALUES),
    values: z.array(ListingOptionValue).min(1).max(MAX_OPTION_VALUES),
  })
  .strict()
  .superRefine((group, ctx) => {
    const issue = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    if (group.selection === "SINGLE" && (group.max !== 1 || group.min !== (group.required ? 1 : 0))) issue("SINGLE: max 1, min 1 when required else 0");
    if (group.selection === "MULTI" && (group.min > group.max || group.max > group.values.length)) issue("MULTI: min ≤ max ≤ number of values");
    if (group.selection === "MULTI" && group.required !== group.min >= 1) issue("MULTI: required exactly when min ≥ 1");
    if (new Set(group.values.map((value) => value.id)).size !== group.values.length) issue("duplicate value id");
  });

export const ListingOptions = z
  .object({ version: z.literal(1), groups: z.array(ListingOptionGroup).max(MAX_OPTION_GROUPS) })
  .strict()
  .superRefine((options, ctx) => {
    const ids = options.groups.flatMap((group) => [group.id, ...group.values.map((value) => value.id)]);
    if (new Set(ids).size !== ids.length) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "group and value ids must be unique within a listing" });
  });
export type ListingOptions = z.infer<typeof ListingOptions>;
export type ListingOptionGroup = z.infer<typeof ListingOptionGroup>;

/**
 * What a seller sends to define options: the same shape, ids optional for new groups and values
 * (the server assigns them; existing ids are kept stable). No price field other than deltaMinor.
 */
export const ListingOptionsInput = z
  .object({
    groups: z
      .array(
        z
          .object({
            id: OptionId.optional(),
            kind: z.enum(OPTION_GROUP_KINDS),
            label: label(40),
            selection: z.enum(["SINGLE", "MULTI"]),
            required: z.boolean(),
            min: z.number().int().min(0).max(MAX_OPTION_VALUES).optional(),
            max: z.number().int().min(1).max(MAX_OPTION_VALUES).optional(),
            values: z
              .array(
                z
                  .object({
                    id: OptionId.optional(),
                    label: label(60),
                    colorHex: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
                    imageUrl: z.string().max(1000).regex(/^(?:https:\/\/|\/)[^\s"'<>]+$/).optional(),
                    deltaMinor: z.number().int().min(0).max(MAX_OPTION_DELTA_MINOR),
                    available: z.boolean().default(true),
                  })
                  .strict(),
              )
              .min(1)
              .max(MAX_OPTION_VALUES),
          })
          .strict(),
      )
      .max(MAX_OPTION_GROUPS),
  })
  .strict();
export type ListingOptionsInput = z.infer<typeof ListingOptionsInput>;

/** A buyer's selection: value ids only (never a price). */
export const OptionSelection = z.array(OptionId).max(MAX_SELECTED_VALUES);

/** One chosen value as the cart and the order snapshot show it. */
export type SelectedOption = { groupId: string; groupLabel: string; valueId: string; valueLabel: string; deltaMinor: number };
