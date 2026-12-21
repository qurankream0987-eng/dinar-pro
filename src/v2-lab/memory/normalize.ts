const ARABIC_INDIC_MAP: Record<string, string> = {
  "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4",
  "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9",
  "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4",
  "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9",
};

const STOPWORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "have", "will", "are", "was",
  "من", "في", "على", "الى", "عن", "او", "ثم", "لكن", "هو", "هي", "ما", "لا", "يا",
  "كل", "بعد", "قبل", "مع", "هذا", "هذه", "ذلك", "التي", "الذي", "كان", "كانت",
  "انا", "انت", "بس", "بدي", "ابي", "اذا", "ان", "قد", "هل", "شو", "وش", "شنو", "ايش",
]);

/** Deterministic privacy & secret guard — blocks tokens, passwords, OTPs, cards, IBANs, URLs, emails. */
const UNSAFE_SECRET_PATTERNS: RegExp[] = [
  /password|passcode|\botp\b|api[ _-]?key|secret|access[ _-]?token|\bcvv\b|\biban\b/iu,
  /كلمه\s+(?:المرور|السر)|رمز\s+(?:التحقق|الدخول)|حساب\s+بنكي|رقم\s+البطاقه|جواز\s+السفر/iu,
  /sk-[a-z0-9]{12,}|dnr_[a-z0-9_-]{8,}|ghp_[a-z0-9]{12,}/iu,
  /https?:\/\/\S+/iu,
  /[\w.+-]+@[\w.-]+\.[a-z]{2,}/iu,
  /[A-Za-z0-9_-]{40,}/,
  /\b(?:\d[ -]?){13,19}\b/,
];

/** Normalizes Arabic/Latin text for consistent keyword matching and topic keys. */
export function normalizeMemoryText(input: string): string {
  return input
    .normalize("NFKC")
    .replace(/[٠-٩۰-۹]/g, (d) => ARABIC_INDIC_MAP[d] ?? d)
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670ـ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}\s_-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function normalizeTopicKey(topic: string): string {
  return normalizeMemoryText(topic).replace(/\s+/g, "-").slice(0, 80);
}

/** Splits normalized text into unique meaningful tokens (length ≥ 2, stopwords removed). */
export function tokenizeMemoryText(input: string): string[] {
  const norm = normalizeMemoryText(input);
  if (!norm) return [];
  const seen = new Set<string>();
  for (const raw of norm.split(/\s+/)) {
    if (raw.length < 2 || STOPWORDS.has(raw)) continue;
    seen.add(raw);
  }
  return [...seen];
}

/** Returns false if the text looks like a secret, credential, payment card, URL, or email. */
export function isSafeMemoryContent(input: string): boolean {
  const trimmed = input.trim();
  if (trimmed.length < 2 || trimmed.length > 500) return false;
  const normalized = normalizeMemoryText(trimmed);
  return !UNSAFE_SECRET_PATTERNS.some((re) => re.test(trimmed) || re.test(normalized));
}

/** Best-effort redaction before rendering any entry into an LLM prompt. */
export function redactForPrompt(text: string): string {
  return text
    .replace(/[\w.+-]+@[\w.-]+\.[a-z]{2,}/giu, "[email]")
    .replace(/https?:\/\/\S+/giu, "[url]")
    .replace(/\b(?:\d[ -]?){13,19}\b/g, "[redacted-number]")
    .replace(/\s+/g, " ")
    .trim();
}
