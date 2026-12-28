/** Where the ownership code goes, per platform. Only places we are sure of are named. */
const STEPS: Record<string, string[]> = {
  SHOPIFY: ["افتح Online Store ثم Themes.", "من قائمة القالب الحالي اختر Edit code.", "افتح الملف theme.liquid.", "ألصق الرمز في سطر جديد تحت <head> مباشرة، ثم Save."],
  WOOCOMMERCE: ["افتح لوحة WordPress.", "افتح إضافة أكواد الرأس عندك، مثل WPCode. إن لم تكن موجودة فأضفها من Plugins.", "ألصق الرمز في خانة Header، ثم Save."],
  SALLA: ["افتح لوحة تحكم سلة.", "افتح المكان الذي تضع فيه رمز التحقق من Google أو الأكواد المخصصة.", "ألصق الرمز كاملًا ثم احفظ. إن لم تجد المكان فأرسل الرمز إلى دعم سلة."],
  ZID: ["افتح لوحة تحكم زد.", "افتح المكان الذي تضع فيه رمز التحقق من Google أو الأكواد المخصصة.", "ألصق الرمز كاملًا ثم احفظ. إن لم تجد المكان فأرسل الرمز إلى دعم زد."],
};
const CUSTOM = ["افتح ملف الصفحة الرئيسية لموقعك.", "ألصق الرمز في سطر جديد تحت <head> مباشرة.", "احفظ وانشر الموقع. إن بنى الموقع غيرك فاضغط «أرسلها لمطوّري»."];

export function StoreCodeSteps({ platform, developer }: { platform?: string; developer?: boolean }) {
  const steps = STEPS[platform ?? ""] ?? (developer ? [...CUSTOM.slice(0, 2), "احفظ وانشر الموقع."] : CUSTOM);
  return (
    <ol className="mt-1 list-decimal space-y-1 ps-5" data-testid="store-code-steps" data-platform={STEPS[platform ?? ""] ? platform : "CUSTOM"}>
      {steps.map((step) => <li key={step}><bdi>{step}</bdi></li>)}
    </ol>
  );
}

const TAG = /^<meta name="dinar-connect-verification" content="([A-Za-z0-9_-]{16,64})">$/;
const HOST = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/;
/** The code travels after «#», so it reaches the developer's browser and no server log. It is public once placed. */
export function setupLink(card: { hostname: string; platform?: string; metaTag?: string; challengeExpiresAt?: string }) {
  const code = TAG.exec(card.metaTag ?? "")?.[1];
  if (!code) return undefined;
  return `${window.location.origin}/connect/setup#${new URLSearchParams({ host: card.hostname, code, platform: card.platform ?? "", until: card.challengeExpiresAt ?? "" })}`;
}
/** Everything in the link is untrusted: only a plain host and a code of our own shape are shown. */
export function readSetupLink(hash: string) {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const host = (params.get("host") ?? "").toLowerCase(), code = params.get("code") ?? "", until = new Date(params.get("until") ?? "");
  const metaTag = `<meta name="dinar-connect-verification" content="${code}">`;
  if (!HOST.test(host) || !TAG.test(metaTag)) return undefined;
  return { host, metaTag, platform: params.get("platform") ?? "", until: Number.isNaN(until.getTime()) ? undefined : until };
}
