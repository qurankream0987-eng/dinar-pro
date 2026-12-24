/**
 * How a Jordanian user speaks, read from their words alone: Ammani, Zarqawi, or standard Arabic.
 *
 * The two city dialects share most of their words, so no single word decides. Each message gives a
 * bounded amount of evidence, older messages count less, and only a clear lead is a reading; a person
 * who says where they are from settles it. Naming the city («توصيل للزرقاء») is not evidence. The words
 * below are a first list and need tuning with real calls.
 */
export type DialectReading = { dialect: "ZARQAWI" | "AMMANI" | "FUSHA" | "UNKNOWN"; confidence: number };

export const normalizeSpeech = (text: string) =>
  text.normalize("NFKC").toLowerCase().replace(/[\u064B-\u065F\u0670\u0640]/gu, "").replace(/[أإآٱ]/gu, "ا").replace(/ى/gu, "ي").replace(/ة/gu, "ه").replace(/[ؤئ]/gu, "ء");

type Side = "z" | "a" | "f";
const word = (words: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:و|ف)?(?:${words})(?![\\p{L}\\p{N}])`, "u");
const SIGNALS: ReadonlyArray<readonly [Side, number, RegExp]> = [
  // Sounds written as they are said: k as «تش/چ», q as «گ», and the emphatic «هاظ».
  ["z", 1, /[چگ]|(?<![\p{L}])\p{L}{2,}تش(?![\p{L}])/u],
  ["z", 1, word("هاظ|هاظا|هاظي|هيتش|ليتش|هظاك|هظول")],
  ["z", 0.8, word("هسع|هسعيات|هسعيت|وينتا|ايمتا|هان|هانا|غاد|جاي وغاد")],
  ["z", 0.6, word("ولك|ولا يا زلمه|يا خوي|يا خال|يا قرابه|يا قرابتي|زلام|ازلام")],
  ["z", 0.5, word("هسا|هسه|اشي|بكفي|قديه")],
  ["a", 1, word("هلا|هلق|هلء")],
  ["a", 0.8, word("عنجد|كتير|اديش|شو في ما في|نحنا|هيك شي|لاء")],
  ["a", 0.5, word("منيح|منيحه|شوي شوي|بليز|ماشي الحال|كيفك")],
  ["f", 1, word("سوف|لماذا|الذي|التي|الذين|هل|ماذا|ارغب|استطيع|يمكنني|لدي|ليس|لست|اود")],
  ["f", 0.5, word("اريد|كيف يمكن|من فضلك|حيث|كذلك|ايضا")],
];
const NOT = "(?:مش|مو|ما|لست|ليس|مانا|ماني)";
const FROM_ZARQA = new RegExp(`(?<!${NOT}\\s)(?<![\\p{L}])(?:انا|احنا|اني)\\s+(?:اصلا\\s+|اصلي\\s+)?(?:زرقاوي|زرقاويه|زرقاويين|(?:من|ساكن في|ساكن ب|ساكنه في|ابن|بنت)\\s*(?:ال)?زرقا(?:ء)?)(?![\\p{L}])`, "u");
const FROM_AMMAN = new RegExp(`(?<!${NOT}\\s)(?<![\\p{L}])(?:انا|احنا|اني)\\s+(?:اصلا\\s+|اصلي\\s+)?(?:(?:من|ساكن في|ساكن ب|ساكنه في|ابن|بنت)\\s*عمان)(?![\\p{L}])`, "u");
const FUSHA = /(?<![\p{L}])(?:بال|ب|ال)?(?:فصحي|فصيح|فصيحه)(?![\p{L}])/u;
const NO = /(?:^|\s)(?:لا|بدون|بلا|مش|مو|بلاش|بطل)\s/u;
/** «احكي بالفصحى»: no dialect is to be put on this person until they speak one again. */
export const asksForFusha = (text: string) => FUSHA.test(normalizeSpeech(text)) && !NO.test(normalizeSpeech(text));

/** One message alone never reaches a reading, however many such words it has. */
const MOST_FROM_ONE = 1.4;
const SELF_TOLD = 4;
const FADE = 0.9;
const ENTER = 0.6;
const LEAVE = 0.35;

function evidence(text: string): Record<Side, number> {
  const given = { z: 0, a: 0, f: 0 };
  // A long text is usually pasted, not said.
  if (text.length > 600) return given;
  const said = normalizeSpeech(text);
  for (const [side, weight, pattern] of SIGNALS) if (pattern.test(said)) given[side] += weight;
  for (const side of ["z", "a", "f"] as const) given[side] = Math.min(given[side], MOST_FROM_ONE);
  if (FROM_ZARQA.test(said)) given.z = SELF_TOLD;
  else if (FROM_AMMAN.test(said)) given.a = SELF_TOLD;
  return given;
}

/** Reads the messages in order, oldest first. A reading holds until the evidence for it is clearly gone. */
export function dialectOf(messages: readonly string[]): DialectReading {
  const total = { z: 0, a: 0, f: 0 };
  let zarqawi = false;
  const share = (side: Side) => total[side] / (total.z + total.a + total.f + 1);
  for (const message of messages) {
    if (asksForFusha(message)) {
      Object.assign(total, { z: 0, a: 0, f: SELF_TOLD });
      zarqawi = false;
      continue;
    }
    const given = evidence(message);
    // «نعم» says nothing about a dialect, so it does not weaken what is known.
    if (!given.z && !given.a && !given.f) continue;
    for (const side of ["z", "a", "f"] as const) total[side] = total[side] * FADE + given[side];
    zarqawi = share("z") >= (zarqawi ? LEAVE : ENTER);
  }
  const rounded = (side: Side) => Math.round(share(side) * 100) / 100;
  if (zarqawi) return { dialect: "ZARQAWI", confidence: rounded("z") };
  if (share("a") >= ENTER) return { dialect: "AMMANI", confidence: rounded("a") };
  if (share("f") >= ENTER) return { dialect: "FUSHA", confidence: rounded("f") };
  return { dialect: "UNKNOWN", confidence: Math.max(rounded("z"), rounded("a"), rounded("f")) };
}
