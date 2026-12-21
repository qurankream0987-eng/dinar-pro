/**
 * Store theme by speech (owner request 2026-12-21): «غيّر ألوان متجري» shows the seven presets;
 * «ألوان متجري: تقني» saves one on the store. Presentation only: the theme changes the colours of
 * that store's cards and nothing else (no price, listing or permission).
 */
import { STORE_THEME_PRESET_IDS, type StoreThemeId } from "@workspace/api-zod/smart-store-card";

export const STORE_THEMES: ReadonlyArray<{ id: StoreThemeId; label: string; words: RegExp }> = [
  { id: "WARM_CRAFT", label: "دافئ للضيافة والمطاعم", words: /(?:^|\s)(?:دافي|دافئ|برتقالي)(?:\s|$)/u },
  { id: "MINIMAL_EDITORIAL", label: "تحريري للأزياء", words: /(?:^|\s)(?:تحريري|عنابي|خمري)(?:\s|$)/u },
  { id: "TECH_SLATE", label: "تقني للإلكترونيات", words: /(?:^|\s)(?:تقني|بنفسجي|نيلي)(?:\s|$)/u },
  { id: "ORGANIC_HOME", label: "طبيعي للأثاث والمنزل", words: /(?:^|\s)(?:طبيعي|زمردي)(?:\s|$)/u },
  { id: "FRESH_MARKET", label: "طازج للبقالة والتموين", words: /(?:^|\s)(?:طازج|اخضر)(?:\s|$)/u },
  { id: "TRUST_SERVICE", label: "مهني للخدمات والمواعيد", words: /(?:^|\s)(?:مهني|ازرق)(?:\s|$)/u },
  { id: "NAVY_GOLD", label: "كلاسيكي جاسم (كحلي وذهبي)", words: /(?:^|\s)(?:كلاسيكي|كحلي|ذهبي)(?:\s|$)/u },
];

/** The saved theme, or undefined for anything that is not one of the seven presets. */
export function storeThemeOf(profile: unknown): StoreThemeId | undefined {
  const value = profile && typeof profile === "object" ? (profile as { themeId?: unknown }).themeId : undefined;
  return typeof value === "string" && (STORE_THEME_PRESET_IDS as readonly string[]).includes(value) ? (value as StoreThemeId) : undefined;
}

export const storeThemeLabel = (id: StoreThemeId) => STORE_THEMES.find((theme) => theme.id === id)!.label;

const THEME_SUBJECT =
  /(?:^|\s)(?:ال)?(?:الوان|لون|ثيم|شكل|مظهر|ستايل|تصميم|هويه)(?:\s+(?:جديد|جديده|ثاني|ثانيه|اخر|احلي))?\s+(?:ل|حق\s+)?(?:متجري|المتجر|نشاطي|النشاط|مطعمي|المطعم|محلي|المحل)(?:\s|$)/u;
const RESET = /(?:^|\s)(?:الافتراضي|الافتراضيه|التلقائي|التلقائيه|الاصلي|الاصليه)(?:\s|$)/u;

/** On text already folded by normalizeBusinessText. Undefined when the message is not about the store's colours. */
export function storeThemeRequest(text: string): { kind: "PICK" } | { kind: "RESET" } | { kind: "SET"; id: StoreThemeId } | undefined {
  if (!THEME_SUBJECT.test(text) || /[0-9]/.test(text)) return undefined;
  if (RESET.test(text)) return { kind: "RESET" };
  const named = STORE_THEMES.filter((theme) => theme.words.test(text));
  return named.length === 1 ? { kind: "SET", id: named[0]!.id } : { kind: "PICK" };
}
