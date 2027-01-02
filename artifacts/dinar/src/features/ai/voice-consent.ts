import { api } from "@/account/Account";

/** What the user reads before voice is used. A change here needs a new VOICE_NOTICE_VERSION on the server. */
export const VOICE_NOTICE_VERSION = "voice-2026-12-25";
export const VOICE_NOTICE = [
  "صوتك يُرسل إلى Groq أو Deepgram ليتحول إلى نص، والمكالمة تمر عبر LiveKit وقد تصل إلى Google (Gemini) ليرد عليك بالصوت. جاسم لا يحفظ تسجيلًا لصوتك، ويحفظ النص في محادثتك.",
  "نص رد جاسم قد يُرسل إلى ElevenLabs ليُقرأ لك. هؤلاء المزودون خارج الأردن، وقد يحتفظون بما يصلهم حسب سياساتهم.",
  "الموافقة اختيارية. تقدر تكتب دائمًا، وتوقفها متى شئت من حسابك.",
] as const;

let given: boolean | undefined;
/** Only a yes is remembered in the page: the server decides again on every request. */
export async function voiceConsentGiven(): Promise<boolean> {
  if (given) return true;
  const state = (await api("/ai/voice-consent")) as { granted: boolean };
  given = state.granted;
  return given;
}
export async function saveVoiceConsent(granted: boolean): Promise<void> {
  await api("/ai/voice-consent", "PUT", { granted, version: VOICE_NOTICE_VERSION });
  given = granted;
}
/** The account changed, or the server said no. */
export const forgetVoiceConsent = () => { given = undefined; };
