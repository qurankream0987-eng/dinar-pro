/**
 * Connect shopping P2 (DINAR_CONNECT_VARIANTS): the store's own choices for an item (size, colour…),
 * picked by tap or by words before its order tool is asked. Pure helpers; no I/O.
 */
import { foldArabicLetters, normalizeDigits } from "../ai/arabic-normalization";

export type OfferOption = { name: string; values: string[] };

export function connectVariantsEnabled(env: NodeJS.ProcessEnv = process.env) {
  return env.DINAR_CONNECT_VARIANTS?.trim().toLowerCase() === "true";
}

/** schema.org ProductGroup `variesBy` terms read from a store page, with their Arabic names. */
const VARIES_BY: Record<string, string> = { size: "المقاس", color: "اللون", material: "الخامة", pattern: "النقشة" };

const termName = (value: unknown) => (typeof value === "string" ? value.replace(/^https?:\/\/schema\.org\//, "") : "");

/** Pure: the choices a ProductGroup's variants state, in page order; undefined when none are clear. */
export function productGroupOptions(group: Record<string, unknown>): OfferOption[] | undefined {
  const variesBy = (Array.isArray(group.variesBy) ? group.variesBy : [group.variesBy]).map(termName).filter((name) => VARIES_BY[name]);
  const variants = Array.isArray(group.hasVariant) ? group.hasVariant.filter((item): item is Record<string, unknown> => !!item && typeof item === "object" && !Array.isArray(item)) : [];
  if (!variesBy.length || !variants.length || variants.length > 100) return undefined;
  const options: OfferOption[] = [];
  for (const property of [...new Set(variesBy)].slice(0, 4)) {
    const values: string[] = [];
    for (const variant of variants) {
      const raw = variant[property];
      const value = typeof raw === "string" ? raw.trim() : typeof raw === "number" ? String(raw) : "";
      if (value && value.length <= 60 && !values.includes(value)) values.push(value);
    }
    if (values.length >= 1 && values.length <= 20) options.push({ name: VARIES_BY[property]!, values });
  }
  return options.length ? options : undefined;
}

const fold = (value: string) => foldArabicLetters(normalizeDigits(value)).replace(/ة/g, "ه").replace(/\s+/g, " ").trim();

/**
 * Pure: the value the person chose for one option, by tap («المقاس: M») or words («M»، «مقاس M»،
 * «الأسود»). Only one of the store's own values; never a guess between two.
 */
export function chosenValue(option: OfferOption, message: string): string | undefined {
  let text = fold(message).replace(/^(?:ال)?(?:مقاس|لون|خامه|نقشه|المقاس|اللون)\s*[:：]?\s*/u, "");
  const name = fold(option.name);
  if (text.startsWith(name)) text = text.slice(name.length).replace(/^\s*[:：]\s*/, "").trim();
  const exact = option.values.filter((value) => fold(value) === text || fold(value) === text.replace(/^ال/u, ""));
  if (exact.length === 1) return exact[0];
  return undefined;
}

/** Pure: the tool argument that takes an option, by its name (size ↔ «المقاس», color ↔ «اللون»). */
export function optionArgument(properties: Record<string, unknown>, option: OfferOption): string | undefined {
  const patterns: Record<string, RegExp> = { المقاس: /(?:^|_)size$|Size$|مقاس/i, اللون: /(?:^|_)colou?r$|Colou?r$|لون/i, الخامة: /material/i, النقشة: /pattern/i };
  const pattern = patterns[option.name];
  return Object.keys(properties).find((name) => (pattern ? pattern.test(name) : name.toLowerCase() === option.name.toLowerCase()));
}

/** Pure: the chosen values as one line («المقاس M، اللون أسود»), for the order's details. */
export const choicesLine = (choices: Record<string, string>) =>
  Object.entries(choices).map(([name, value]) => `${name} ${value}`).join("، ");
