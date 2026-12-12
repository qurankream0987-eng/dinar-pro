/**
 * Complementary suggestions for a buyer's search (contact-first release).
 *
 * A short, reviewed list of "goes with" relations (shampoo → conditioner, loofah; phone → case,
 * charger …). For each relation the buyer's request triggers, the marketplace is searched for REAL
 * published listings of the complement; only those are suggested, at most three, each with the
 * reason it may help. Nothing is suggested when no listing exists, when the buyer asked for only
 * the item («فقط», «بدون اقتراحات», «لحاله», «no extras»…), when the candidate is the same
 * product type / an alternative rather than a complement (checked across title, category, and
 * description), when it exceeds a stated budget ceiling, or when it is already among direct results.
 * Suggestions are labelled as complementary, never mixed into what the buyer asked for, and carry
 * no invented price, stock or specification: the listing card shows what the seller declared.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { normalizeSearch } from "../ai/search-context";
import type { ListingRecord } from "./dinar-data";
import { searchMarketplaceListings } from "./marketplace-listings";

export type ComplementItem = {
  search: string;
  label: string;
  reason: string;
  /** Product types that represent the primary item / alternative, never a complement. */
  excludePrimary: RegExp;
};

export type ComplementRule = {
  trigger: RegExp;
  items: ComplementItem[];
};

export const COMPLEMENT_RULES: readonly ComplementRule[] = [
  {
    trigger: /(?:^|\s)(?:ال)?شامب[وو]|(?:^|\s)shampoo/iu,
    items: [
      {
        search: "بلسم",
        label: "بلسم",
        reason: "يكمل الشامبو بترطيب الشعر بعد الغسل، ويفيد خصوصًا مع الشعر الجاف",
        excludePrimary: /(?:^|\s)(?:ال)?شامب[وو]|shampoo/iu,
      },
      {
        search: "ليفة",
        label: "ليفة استحمام",
        reason: "أداة استحمام تُستخدم مع منتجات العناية",
        excludePrimary: /(?:^|\s)(?:ال)?شامب[وو]|shampoo/iu,
      },
    ],
  },
  {
    trigger: /(?:^|\s)(?:ال)?(?:جوال|هاتف|موبايل|ايفون|آيفون|سامسونج)|(?:^|\s)(?:phone|iphone)/iu,
    items: [
      {
        search: "كفر جوال",
        label: "كفر حماية",
        reason: "يحمي الجوال من الخدوش والسقوط",
        excludePrimary: /(?:^|\s)(?:ال)?(?:جوال|هاتف|موبايل|ايفون|آيفون|سامسونج)|(?:^|\s)(?:phone|iphone|smartphone)/iu,
      },
      {
        search: "شاحن",
        label: "شاحن",
        reason: "مفيد إن لم يأتِ الجوال مع شاحن أو احتجت شاحنًا إضافيًا",
        excludePrimary: /(?:^|\s)(?:ال)?(?:جوال|هاتف|موبايل|ايفون|آيفون|سامسونج)|(?:^|\s)(?:phone|iphone|smartphone)/iu,
      },
    ],
  },
  {
    trigger: /(?:^|\s)(?:ال)?(?:لابتوب|لاب توب)|(?:^|\s)laptop/iu,
    items: [
      {
        search: "شنطة لابتوب",
        label: "حقيبة لابتوب",
        reason: "لحمل الجهاز وحمايته في التنقل",
        excludePrimary: /(?:^|\s)(?:ال)?(?:لابتوب|لاب توب)|(?:^|\s)laptop/iu,
      },
      {
        search: "ماوس",
        label: "فأرة",
        reason: "تسهّل العمل الطويل على اللابتوب",
        excludePrimary: /(?:^|\s)(?:ال)?(?:لابتوب|لاب توب)|(?:^|\s)laptop/iu,
      },
    ],
  },
  {
    trigger: /(?:^|\s)(?:ال)?كاميرا|(?:^|\s)camera/iu,
    items: [
      {
        search: "بطاقة ذاكرة",
        label: "بطاقة ذاكرة",
        reason: "لتخزين الصور والفيديو",
        excludePrimary: /(?:^|\s)(?:ال)?كاميرا|(?:^|\s)camera/iu,
      },
    ],
  },
  {
    trigger: /(?:^|\s)(?:ال)?(?:بلايستيشن|بلاستيشن)|(?:^|\s)playstation/iu,
    items: [
      {
        search: "يد تحكم",
        label: "يد تحكم إضافية",
        reason: "للعب مع شخص آخر",
        excludePrimary: /(?:^|\s)(?:ال)?(?:بلايستيشن|بلاستيشن)|(?:^|\s)playstation/iu,
      },
    ],
  },
];

/**
 * The buyer's own words for the current turn. Search paths pass a cleaned query («شامبو») that has
 * lost «فقط» / «بدون اقتراحات»; the opt-out is read from what the buyer actually typed.
 */
const turnText = new AsyncLocalStorage<string>();
export function withTurnText<T>(text: string, run: () => T): T {
  return turnText.run(text, run);
}

const ONLY_THE_ITEM =
  /(?:^|\s)(?:فقط|بس|لحاله|لوحده|بدون اقتراحات|بلا اقتراحات|بدون إضافات|بدون اضافات|لا تقترح|لا تضيف|ما أبي غيره|ما ابي غيره)(?:\s|$)|\bonly\b|\bjust the\b|\bno suggestions\b|\bno extras\b|\bwithout suggestions\b/iu;

const BUDGET_CEILING_RE =
  /(?:بحد أقصى|لا يتجاوز|أقل من|اقل من|تحت|ميزانيتي|حدي|max(?:imum)?|under|below|budget(?:\s+of)?)\s*(\d+(?:[.,]\d+)?)/iu;

/** Extracts an explicit buyer budget ceiling in minor units, if stated. */
export function extractBudgetCeilingMinor(text: string, minorUnitScale = 3): number | null {
  const match = BUDGET_CEILING_RE.exec(text);
  if (!match) return null;
  const amount = Number.parseFloat(match[1]!.replace(",", "."));
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return Math.round(amount * 10 ** minorUnitScale);
}

/** Returns true when the candidate listing is the primary product type / alternative, not a complement. */
export function isSameProductTypeOrAlternative(
  candidate: Pick<ListingRecord, "title" | "category" | "description">,
  item: ComplementItem,
  request: string,
): boolean {
  const titleNorm = ` ${normalizeSearch(String(candidate.title ?? ""))} `;
  const categoryNorm = ` ${normalizeSearch(String(candidate.category ?? ""))} `;
  const descNorm = ` ${normalizeSearch(String(candidate.description ?? ""))} `;
  // Note: a case/charger title like "كفر جوال" intentionally contains "جوال" — only reject if the
  // candidate's *leading* product noun or category/description is the primary item itself rather than
  // the complement ("شاحن" / "كفر" / "بلسم" / "شنطة").
  const complementHead = normalizeSearch(item.search).split(/\s+/u)[0]!;
  const titleStartsWithComplement = titleNorm.trimStart().startsWith(complementHead);
  if (!titleStartsWithComplement && (item.excludePrimary.test(titleNorm) || item.excludePrimary.test(categoryNorm))) {
    return true;
  }
  if (
    !titleStartsWithComplement &&
    COMPLEMENT_RULES.some(
      (rule) =>
        (rule.trigger.test(` ${normalizeSearch(request)} `) || rule.trigger.test(request)) &&
        (rule.trigger.test(titleNorm) || rule.trigger.test(descNorm)),
    )
  ) {
    return true;
  }
  return false;
}

/** The relations a request triggers (empty when the buyer asked for the item only). */
export function complementRulesFor(request: string, userMessage?: string): ComplementItem[] {
  const text = ` ${normalizeSearch(request)} `;
  const typed = turnText.getStore() ?? userMessage ?? "";
  if (
    ONLY_THE_ITEM.test(text) ||
    ONLY_THE_ITEM.test(request) ||
    ONLY_THE_ITEM.test(typed) ||
    ONLY_THE_ITEM.test(` ${normalizeSearch(typed)} `)
  ) {
    return [];
  }
  const items: ComplementItem[] = [];
  for (const rule of COMPLEMENT_RULES) {
    if (rule.trigger.test(text) || rule.trigger.test(request)) items.push(...rule.items);
  }
  // The buyer already asked for the complement itself («شامبو وبلسم»): it is not a suggestion.
  return items
    .filter((item) => {
      const head = normalizeSearch(item.search).split(/\s+/u)[0]!;
      return !text.includes(` ${head} `) && !text.includes(` و${head} `);
    })
    .slice(0, 4);
}

/**
 * H7 — smart complements: a model may PROPOSE relations; the server decides.
 *
 * The proposer is a port (no provider ships with it; wiring a model is an owner decision). It is
 * consulted only when DINAR_SMART_COMPLEMENTS=true and one is registered. Every proposal is
 * validated here: bounded strings, at most three, no figures in the reason (so no invented price,
 * size or spec), not the requested item itself, not already asked for. Each surviving proposal then
 * goes through the same real-listing search, alternative check and budget ceiling as the fixed
 * rules. The opt-out always wins, and a failing, slow or empty proposer falls back to the rules.
 */
export type ComplementProposal = { search: string; label: string; reason: string };
export type ComplementProposer = (input: { request: string }) => Promise<unknown>;

let complementProposer: ComplementProposer | undefined;
export function setComplementProposer(proposer: ComplementProposer | undefined): void {
  complementProposer = proposer;
}
export function smartComplementsEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.DINAR_SMART_COMPLEMENTS === "true" && complementProposer !== undefined;
}

const escapeRe = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Validates raw proposer output; returns only proposals the server accepts. */
export function validateComplementProposals(raw: unknown, request: string): ComplementProposal[] {
  if (!Array.isArray(raw)) return [];
  const requestText = ` ${normalizeSearch(request)} `;
  const seen = new Set<string>();
  const out: ComplementProposal[] = [];
  for (const entry of raw.slice(0, 12)) {
    if (!entry || typeof entry !== "object") continue;
    const { search, label, reason } = entry as Record<string, unknown>;
    if (typeof search !== "string" || typeof label !== "string" || typeof reason !== "string") continue;
    const s = search.trim(), l = label.trim(), r = reason.trim();
    if (s.length < 2 || s.length > 40 || l.length < 2 || l.length > 30 || r.length < 5 || r.length > 120) continue;
    if (/[\d٠-٩]/u.test(r) || /[<>{}]|https?:/iu.test(`${s} ${l} ${r}`)) continue;
    const head = normalizeSearch(s).split(/\s+/u)[0] ?? "";
    if (head.length < 2 || requestText.includes(` ${head} `) || requestText.includes(` و${head} `)) continue;
    if (seen.has(head)) continue;
    seen.add(head);
    out.push({ search: s, label: l, reason: r });
    if (out.length >= 3) break;
  }
  return out;
}

/** The primary item's own words, used to reject a proposed "complement" that is an alternative. */
function primaryPattern(request: string): RegExp {
  const rule = COMPLEMENT_RULES.find((candidate) => candidate.trigger.test(` ${normalizeSearch(request)} `) || candidate.trigger.test(request));
  if (rule) return rule.items[0]!.excludePrimary;
  const words = normalizeSearch(request).split(/\s+/u).filter((word) => word.length >= 3).slice(0, 4);
  return words.length ? new RegExp(`(?:^|\\s)(?:ال)?(?:${words.map(escapeRe).join("|")})`, "iu") : /$^/u;
}

/** Relations for this request: validated model proposals when enabled, else the fixed rules. */
export async function complementItemsFor(request: string, userMessage?: string, env: NodeJS.ProcessEnv = process.env): Promise<ComplementItem[]> {
  const rules = complementRulesFor(request, userMessage);
  const typed = turnText.getStore() ?? userMessage ?? "";
  if (ONLY_THE_ITEM.test(` ${normalizeSearch(request)} `) || ONLY_THE_ITEM.test(request) || ONLY_THE_ITEM.test(typed) || ONLY_THE_ITEM.test(` ${normalizeSearch(typed)} `)) return [];
  const proposer = complementProposer;
  if (!smartComplementsEnabled(env) || !proposer) return rules;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      proposer({ request }),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 1500); }),
    ]);
    const proposals = validateComplementProposals(raw, request);
    if (!proposals.length) return rules;
    const excludePrimary = primaryPattern(request);
    return proposals.map((proposal) => ({ ...proposal, excludePrimary }));
  } catch {
    return rules;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Up to three REAL published listings that complement the request (one per relation, never one of
 * the direct results, never an alternative of the primary product type, and within any stated
 * budget ceiling), each carrying the reason it is suggested. Empty when nothing real exists.
 */
export async function complementListings(
  market: Parameters<typeof searchMarketplaceListings>[0],
  request: string,
  direct: ReadonlySet<string>,
  options?: { maxBudgetMinor?: number | null; userMessage?: string },
): Promise<Array<{ listing: ListingRecord; label: string; reason: string }>> {
  const picked: Array<{ listing: ListingRecord; label: string; reason: string }> = [];
  const typed = turnText.getStore() ?? options?.userMessage ?? request;
  const ceilingMinor =
    options?.maxBudgetMinor && options.maxBudgetMinor > 0
      ? options.maxBudgetMinor
      : extractBudgetCeilingMinor(typed, market.minorUnitScale ?? 3);

  for (const item of await complementItemsFor(request, options?.userMessage)) {
    if (picked.length >= 3) break;
    const found = (await searchMarketplaceListings(market, {
      search: item.search,
      conversational: true,
      sponsoredPlacement: false,
      limit: 5,
    }).catch((): ListingRecord[] => [])) as ListingRecord[];

    const listing = found.find((candidate) => {
      if (direct.has(candidate.id)) return false;
      if (picked.some((entry) => entry.listing.id === candidate.id)) return false;
      if (isSameProductTypeOrAlternative(candidate, item, request)) return false;
      if (ceilingMinor !== null) {
        const rawMinor = (candidate as { unitPriceMinor?: unknown }).unitPriceMinor;
        const parsedUnit = Number(candidate.unitPrice);
        const priceMinor =
          typeof rawMinor === "number"
            ? rawMinor
            : Number.isFinite(parsedUnit) && parsedUnit > 0
              ? Math.round(parsedUnit * 10 ** (market.minorUnitScale ?? 3))
              : null;
        if (priceMinor === null || priceMinor > ceilingMinor) return false;
      }
      return true;
    });
    if (listing) {
      picked.push({
        listing: {
          ...listing,
          recommendationReasons: [`مكمّل مقترح — ${item.label}: ${item.reason}`.slice(0, 120)],
        },
        label: item.label,
        reason: item.reason,
      });
    }
  }
  return picked;
}

/** The sentence that introduces the suggestions; never part of what the buyer asked for. */
export function complementNote(picked: ReadonlyArray<{ label: string; reason: string }>): string {
  if (!picked.length) return "";
  return `وأضفت بعدها ${picked.length === 1 ? "اقتراحًا مكمّلًا اختياريًا" : "اقتراحات مكمّلة اختيارية"} موجودة فعلًا في جاسم: ${picked.map((entry) => `${entry.label} (${entry.reason})`).join("؛ ")}. ليست جزءًا من طلبك؛ قل «بدون اقتراحات» إن لم تردها.`;
}

/** A result set's direct results: complementary suggestions appended after them are left out. */
export function directResultIds(set: { resourceIds: readonly string[]; query?: unknown }): string[] {
  const complements = (set.query as { complements?: Array<{ id?: unknown }> } | null | undefined)?.complements;
  if (!Array.isArray(complements) || !complements.length) return [...set.resourceIds];
  const extra = new Set(complements.map((entry) => entry?.id).filter((id): id is string => typeof id === "string"));
  return set.resourceIds.filter((id) => !extra.has(id));
}
