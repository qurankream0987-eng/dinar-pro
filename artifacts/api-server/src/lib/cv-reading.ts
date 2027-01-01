/**
 * An optional CV sent in the chat (owner, 2027-01-01: «بطاقه خاصه فيها ارفاق سي في وهي اختياري»).
 *
 * The PDF is read with the existing reader (lib/pdf-read, no model). Code picks the job-related facts only:
 * the professional title, years of experience, skills, city and a short summary. They go into the person's
 * own job profile, which stays private until they choose to show it. No birth date, ID number, nationality or
 * family status is read into it. The CV's phone and email are read but not saved: the reply asks once, with the
 * button «اعرض رقمي وبريدي على بطاقتي», and only that press puts them on the card for employers (owner,
 * 2027-01-01: «نعم عدّل»). They can be removed again with a word.
 *
 * DINAR_CV_ATTACH (off by default); it rides on the PDF reader (DINAR_PDF_READ).
 */
import { normalizeDigits } from "../ai/arabic-normalization";
import { parseCity, parseExperienceYears, parseKnownSkills } from "../ai/employment-parser";
import type { ProfileChanges } from "./employment";

export const cvAttachEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_CV_ATTACH?.trim().toLowerCase() === "true";

/** The person says the file is their CV, or its name does. */
export const saysCv = (note: string, fileName: string) =>
  /(?:سيرتي|سيره|سيرة|السيره|السيرة|cv|resume|résumé)/iu.test(`${note} ${fileName}`);

const HEADINGS = {
  title: /^(?:المسمى الوظيفي|المسمى|الوظيفه|الوظيفة|job title|title|position)\s*[:：-]?\s*(.*)$/iu,
  summary: /^(?:نبذه|نبذة|الملخص|ملخص|نبذه عني|نبذة عني|الهدف الوظيفي|summary|profile|about me|objective)\s*[:：-]?\s*(.*)$/iu,
  skills: /^(?:المهارات|مهارات|مهاراتي|skills|technical skills|key skills)\s*[:：-]?\s*(.*)$/iu,
};
/** Any other heading ends the section above it. */
const ANY_HEADING = /^(?:الخبرات|الخبره|الخبرة|الخبرات العمليه|التعليم|المؤهلات|الشهادات|اللغات|الدورات|المراجع|معلومات شخصيه|معلومات شخصية|البيانات الشخصيه|experience|work experience|education|certifications|languages|courses|references|personal information|contact)\b/iu;
/** A line that names a profession, read as the title when no heading names one. */
const PROFESSION = /(?:محاسب|مهندس|مهندسه|مطور|مبرمج|مصمم|مصممه|ممرض|ممرضه|معلم|معلمه|مدرس|مدرسه|سائق|طباخ|شيف|محامي|محاميه|مدير|مديره|مندوب|موظف|فني|كهربائي|سباك|نجار|حداد|ميكانيكي|صيدلاني|طبيب|طبيبه|مسوق|مسوقه|كاتب|مترجم|مترجمه|سكرتير|سكرتيره|كاشير|بائع|بائعه|accountant|engineer|developer|programmer|designer|nurse|teacher|driver|chef|lawyer|manager|technician|pharmacist|doctor|marketer|writer|translator|secretary|cashier|sales)/iu;
const PHONE = /(?:\+?\d[\d\s-]{7,16}\d)/u;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/u;

const clean = (line: string) => line.replace(/^[\s•·▪●○◦*\-–—]+/u, "").replace(/\s+/gu, " ").trim();

export type CvReading = { changes: ProfileChanges; read: string[]; hasPhone: boolean; phone?: string; email?: string };

/** The words of the one button, and the message its press sends. */
export const SHOW_CV_CONTACT = "اعرض رقمي وبريدي على بطاقتي";
const phoneOf = (text: string): string | undefined => {
  for (const match of text.matchAll(/\+?\d[\d\s-]{7,16}\d/gu)) {
    const digits = match[0].replace(/[^\d+]/gu, "");
    if (/^\+?\d{8,15}$/u.test(digits) && !/^(?:19|20)\d{2}(?:19|20)\d{2}$/u.test(digits)) return digits;
  }
  return undefined;
};

/** Pure: the job-related facts of a CV's text. */
export function readCv(text: string): CvReading {
  const lines = normalizeDigits(text).split(/\r?\n/u).map(clean).filter(Boolean);
  const changes: ProfileChanges = {};
  let section: keyof typeof HEADINGS | null = null;
  const bodies: Record<keyof typeof HEADINGS, string[]> = { title: [], summary: [], skills: [] };
  for (const line of lines) {
    const heading = (Object.keys(HEADINGS) as (keyof typeof HEADINGS)[]).find((key) => HEADINGS[key].test(line));
    if (heading) {
      section = heading;
      const rest = line.match(HEADINGS[heading])?.[1]?.trim();
      if (rest) bodies[heading].push(rest);
      continue;
    }
    if (ANY_HEADING.test(line)) { section = null; continue; }
    if (section && bodies[section].length < 8) bodies[section].push(line);
  }
  const safe = (line: string) => !PHONE.test(line) && !EMAIL.test(line);
  const title = [...bodies.title, ...lines.slice(0, 6).filter((line) => line.split(" ").length <= 6 && PROFESSION.test(line))].find((line) => safe(line) && line.length >= 2 && line.length <= 80);
  if (title) changes.professionalTitle = title;
  const years = parseExperienceYears(lines.join(" "));
  if (years !== undefined && /(?:خبره|خبرة|experience|years)/iu.test(text)) changes.experienceYears = years;
  const listed = bodies.skills.flatMap((line) => line.split(/[,،؛;|/•·]+/u)).map(clean).filter((skill) => skill.length >= 2 && skill.length <= 40 && safe(skill));
  const skills = [...new Set([...parseKnownSkills(lines.join(" ")), ...listed])].slice(0, 10);
  if (skills.length) changes.addSkills = skills;
  const city = parseCity(lines.slice(0, 12).join(" "));
  if (city) changes.city = city;
  const summary = bodies.summary.filter(safe).join(" ").slice(0, 400).trim();
  if (summary.length >= 20) changes.summary = summary;
  const read = [
    changes.professionalTitle ? `المسمى: ${changes.professionalTitle}` : null,
    changes.experienceYears !== undefined ? `الخبرة: ${changes.experienceYears} سنوات` : null,
    changes.addSkills?.length ? `المهارات: ${changes.addSkills.join("، ")}` : null,
    changes.city ? `المدينة: ${changes.city}` : null,
    changes.summary ? "نبذة قصيرة" : null,
  ].filter((line): line is string => Boolean(line));
  const joined = lines.join("\n");
  const phone = phoneOf(joined);
  const email = joined.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/u)?.[0]?.toLowerCase().slice(0, 120);
  return { changes, read, hasPhone: Boolean(phone), ...(phone ? { phone } : {}), ...(email ? { email } : {}) };
}

/** The reply after a CV was read into the profile. */
export function cvReplyText(reading: CvReading, discoverable: boolean): string {
  if (!reading.read.length)
    return "استلمت سيرتك، بس ما قدرت أقرأ منها المسمى أو المهارات. قولي بسطر واحد، مثل «أنا محاسب وعندي خبرة 3 سنوات»، وبكمّل ملفك.";
  const privacy = discoverable
    ? "ملفك ظاهر لأصحاب العمل داخل جاسم."
    : "ملفك خاص وما بيشوفه أصحاب العمل إلا إذا اخترت تظهره.";
  const found = [reading.phone ? `رقمك ${reading.phone}` : null, reading.email ? `بريدك ${reading.email}` : null].filter(Boolean).join(" و");
  const phone = found ? ` لقيت بالسيرة ${found}، وما حطيتهم على بطاقتك. إذا بدك أصحاب العمل يتواصلوا معك، اضغط «${SHOW_CV_CONTACT}» وبتظهر بطاقتك لهم ومعها ${reading.phone && reading.email ? "الاثنين" : reading.phone ? "رقمك" : "بريدك"}.` : "";
  return `قرأت سيرتك وحطيت بملفك الوظيفي: ${reading.read.join("، ")}. ${privacy}${phone} قول «سيرتي» لتشوف ملفك وتعدّل عليه أو تظهره، أو «ابحث لي عن وظيفة» وبدوّرلك على اللي بيناسبك.`;
}
