/**
 * How Jassim hears and answers a market's own speech (DINAR_DIALECT_STYLE=true; off by default).
 * Hearing: everyday words the transcriber should spell as people say them, at most 224 tokens.
 * Answering: what "colloquial Jordanian" means in practice, inside the existing market default, so an
 * explicit request, the conversation and a stored preference still come first.
 */
const VOCABULARY: Record<string, string> = {
  JO: "محادثة مع جاسم بالعامية الأردنية: بدي، بدك، شو، شو في، هسا، هلأ، قديش، وين، ليش، منيح، مشان، كمان، لسا، تلفون، خلوي، لابتوب، كنباية، ثلاجة، غسالة، مكيف، صوبة، سيارة، مستعمل، توصيل، كاش، كليك، ليرة، دينار، عمّان، إربد، الزرقاء، السلط، العقبة.",
};
const STYLE: Record<string, string> = {
  JO: "colloquial Jordanian Arabic, natural and light: شو، بدك، هسا، منيح، قديش، مشان. Short sentences; no Egyptian or Gulf words. Keep titles, prices, legal and payment wording exact.",
};

export const dialectStyleEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_DIALECT_STYLE === "true";
export const voiceVocabulary = (countryCode: string, env: NodeJS.ProcessEnv = process.env): string | undefined =>
  dialectStyleEnabled(env) ? VOCABULARY[countryCode.toUpperCase()] : undefined;
export const dialectStyle = (countryCode: string, env: NodeJS.ProcessEnv = process.env): string | undefined =>
  dialectStyleEnabled(env) ? STYLE[countryCode.toUpperCase()] : undefined;

/** The same words one by one, for a transcriber that takes key terms rather than a sentence. */
export const dialectWords = (countryCode: string): string[] =>
  (VOCABULARY[countryCode.toUpperCase()] ?? "").split(":").at(-1)!.split("،").map((word) => word.replace(/\.$/u, "").trim()).filter(Boolean);

const words = (text: string) => text.normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** On silence the transcriber can repeat its word list; three or more of its words in order are not speech. */
export function withoutVocabularyEcho(text: string, vocabulary: string | undefined): string {
  const said = words(text);
  return vocabulary && said.split(" ").length >= 3 && ` ${words(vocabulary)} `.includes(` ${said} `) ? "" : text;
}
