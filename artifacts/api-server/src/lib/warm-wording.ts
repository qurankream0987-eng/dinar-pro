/**
 * Warm wording for the replies Jassim writes in code (owner, 2027-01-01: «نريد الذكاء حتى في الامور التي برمجه بها
 * بحيث يشعر الناس ان جاسم انسان يتكلم ويفهم كالبشر ويقول ممكن اشوفلك اشي يعجبك ومناسب لطلبك»).
 *
 * Only the words change: every count, price and condition stays exactly as the formal line said it, and no
 * line promises anything Jassim does not do. No model is called. DINAR_WARM_WORDING (off by default).
 */
import { countAr } from "./arabic-count";

export const warmWordingEnabled = (env: NodeJS.ProcessEnv = process.env) => env.DINAR_WARM_WORDING?.trim().toLowerCase() === "true";

const offers = (count: number) => countAr(count, { one: "عرض واحد", two: "عرضين", few: "عروض", many: "عرضًا" });
const jobs = (count: number) => countAr(count, { one: "وظيفة وحدة", two: "وظيفتين", few: "وظائف", many: "وظيفة" });
const profiles = (count: number) => countAr(count, { one: "ملف مهني واحد", two: "ملفين مهنيين", few: "ملفات مهنية", many: "ملفًا مهنيًا" });

export const warm = {
  searchFound: (count: number) => `لقيتلك ${offers(count)} ممكن ${count === 1 ? "يعجبك ويناسب" : "تعجبك وتناسب"} طلبك. إذا بدك أرتبهم حسب السعر أو أقارن بينهم، قولي.`,
  searchEmptyFiltered: "ما لقيت إشي مطابق بهالشروط حاليًا. إذا بتشيل شرط، مثل السعر أو المدينة، بدوّرلك مرة ثانية، أو قول «امسح الفلاتر».",
  searchEmpty: "ما لقيت إشي مطابق في جاسم حاليًا. جرّب تقولي اسمه بطريقة ثانية، أو قول «نبّهني إذا توفر» وبخبرك أول ما ينزل.",
  jobsFound: (count: number) => `لقيتلك ${jobs(count)} ممكن تناسبك في جاسم. اختار رقم الوظيفة لتشوف تفاصيلها، وما بقدّم عنك على أي وظيفة إلا بموافقتك.`,
  jobsEmpty: "ما لقيت وظائف منشورة في جاسم تناسب طلبك حاليًا. جرّب تشيل شرط، أو قولي مجالك بكلمات ثانية وبدوّرلك.",
  candidatesFound: (count: number) => `لقيتلك ${profiles(count)} ممكن ${count === 1 ? "يناسب" : "تناسب"} اللي بتدور عليه. كل ملف ظاهر لأن صاحبه اختار يظهره.`,
  candidatesEmpty: "ما لقيت ملفات مهنية ظاهرة تناسب هالمعايير حاليًا. إذا بتخفف شرط، مثل سنوات الخبرة أو المدينة، بدوّرلك مرة ثانية.",
};
