/**
 * When no job fits (owner, 2027-01-01: «وفي حال لم يجد يقول له ارفق السي في وجاسم يصمم بطاقه مناسبه ويبحث له عن
 * شركه مناسبه»). With nothing published, Jassim does not stop at «no results»:
 *  - with no profile to go on, it asks for the CV (or one line typed), so the profile can be made;
 *  - with a field to go on, it names published, verified businesses in that field in Jassim, which may hire.
 * Naming a business sends nothing to it: contacting one stays the person's own choice. No model is called.
 * DINAR_JOB_FALLBACK (off by default).
 */
import { searchPublicBusinesses } from "./business-directory";
import { cvAttachEnabled } from "./cv-reading";

export const jobFallbackEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_JOB_FALLBACK?.trim().toLowerCase() === "true";

type Market = Parameters<typeof searchPublicBusinesses>[0];

/** The words of a field of work, from the search and the person's own profile title. */
export function fieldOf(terms: string[], title: string | undefined): string {
  return [...terms, ...(title ? [title] : [])].join(" ").replace(/\s+/gu, " ").trim().slice(0, 80);
}

/** The line added to an empty job search, and the businesses it names. */
export async function jobFallback(market: Market, input: { terms: string[]; title?: string; hasProfile: boolean }): Promise<{ line: string; businessIds: string[] }> {
  const askCv = cvAttachEnabled() && process.env.DINAR_PDF_READ?.trim().toLowerCase() === "true"
    ? "أرسل سيرتك الذاتية كملف PDF، أو قولي بسطر مثل «أنا محاسب وعندي خبرة 3 سنوات»"
    : "قولي بسطر مثل «أنا محاسب وعندي خبرة 3 سنوات»";
  if (!input.hasProfile && !input.terms.length)
    return { line: ` ${askCv}، وبعملك ملف وظيفي خاص وبدوّرلك على اللي بيناسبك.`, businessIds: [] };
  const field = fieldOf(input.terms, input.title);
  const found = field ? await searchPublicBusinesses(market, { query: field }, 3).catch(() => []) : [];
  const names = found.map((card) => String((card as { name?: unknown }).name ?? "")).filter(Boolean);
  const cv = input.hasProfile ? "" : ` ${askCv}، وبعملك ملف وظيفي خاص يساعدني ألاقيلك الأنسب.`;
  if (!names.length) return { line: ` رح أضل أدوّر، وأول ما تنزل وظيفة بمجالك بتلاقيها هون.${cv}`, businessIds: [] };
  return {
    line: ` بس في جاسم ${names.length === 1 ? "جهة" : "جهات"} بمجالك ممكن ${names.length === 1 ? "تحتاج" : "يحتاجوا"} حدا: ${names.join("، ")}. ما بتواصل مع حدا عنك إلا إذا طلبت.${cv}`,
    businessIds: found.map((card) => String((card as { id?: unknown }).id ?? "")).filter(Boolean),
  };
}
