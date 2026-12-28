import { useCallback, useEffect, useState } from "react";
import { api } from "@/account/Account";
import { Button } from "@/ui/Button";

/**
 * «اربط متجري بمفتاح»: the seller's API link, key and permissions in one card (DINAR_CONNECT_EASY_LINK). «اختبار»
 * reads once and saves nothing. The key goes from its field to the server's vault, never into the conversation.
 */
type Partner = { id: string; role: "OWNER" | "STAFF"; sites: { id: string; hostname: string; status: string }[] };
type Method = "BEARER" | "API_KEY_HEADER" | "BASIC";
const field = "mt-1 min-h-11 w-full rounded-lg border bg-background px-3 py-2 text-foreground focus-visible:outline-2 focus-visible:outline-offset-2";
const hostOf = (link: string) => { try { return new URL(link.trim()).hostname.toLowerCase(); } catch { return ""; } };

/** A key made here, in the seller's browser: 256 random bits. It reaches Jassim only by «اختبار» and «احفظ واربط». */
export function makeStoreKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return `jassim_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}
const KEY_PATH = "/api/jassim/products";
/** What the developer, or the tool that built the site, is asked to add. It names the secret and never holds it. */
const DEVELOPER_NOTE = `أضف إلى موقعي رابط قراءة واحدًا لمساعد التسوق جاسم:
GET ${KEY_PATH}
1. اقرأ المفتاح من متغير الخادم السري JASSIM_KEY، ولا تكتبه في الكود ولا في صفحات الموقع.
2. اقبل الطلب فقط إن كانت ترويسته Authorization: Bearer ثم المفتاح نفسه. غير ذلك أعد 401، وكذلك إن لم يكن JASSIM_KEY موجودًا.
3. أعد JSON بهذا الشكل، للمنتجات المنشورة فقط:
{"products":[{"id":"1","title":"...","price":"7.500","currencyCode":"KWD","available":true,"url":"https://...","imageUrl":"https://..."}]}
4. لا تُعد بيانات زبائن أو طلبات. الرابط للقراءة فقط.`;

function CopyButton({ text, label, testId }: { text: string; label: string; testId: string }) {
  const [state, setState] = useState<"" | "done" | "failed">("");
  return <Button type="button" variant="secondary" data-testid={testId} onClick={() => void navigator.clipboard.writeText(text).then(() => setState("done"), () => setState("failed"))}>
    <span aria-live="polite">{state === "done" ? "نُسخ" : state === "failed" ? "لم يُنسخ. انسخه بيدك" : label}</span>
  </Button>;
}

export function ConnectKeyCard({ onSend }: { onSend?: (message: string) => void }) {
  const [partners, setPartners] = useState<Partner[]>();
  const [link, setLink] = useState(""), [method, setMethod] = useState<Method>("BEARER"), [key, setKey] = useState(""), [user, setUser] = useState("");
  const [allowed, setAllowed] = useState<string[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [said, setSaid] = useState(""), [passed, setPassed] = useState(false), [saved, setSaved] = useState(false), [made, setMade] = useState(false);
  const load = useCallback(async () => setPartners(((await api("/connect/partners")) as Partner[]).filter((row) => row.role === "OWNER")), []);
  useEffect(() => { void load().catch(() => setPartners([])); }, [load]);
  const host = hostOf(link);
  const owner = partners?.find((row) => row.sites.some((site) => site.hostname === host && site.status === "VERIFIED"));
  const credential = () => method === "BEARER" ? { method, token: key.trim() } : method === "BASIC" ? { method, username: user.trim(), password: key } : { method, headerName: "x-api-key", value: key.trim() };
  const act = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true); setError(""); setSaid("");
    try { await work(); } catch (cause) { setError(cause instanceof Error ? cause.message : "لم تكتمل الخطوة. حاول مرة أخرى."); } finally { setBusy(false); }
  };
  // Another link or key was not the one tested.
  const edit = (change: () => void) => { change(); setPassed(false); setSaid(""); setError(""); };
  const test = () => act(async () => {
    const answer = await api("/connect/api-check", "POST", { endpointUrl: link.trim(), credential: credential() });
    if (!answer.ok) throw new Error(answer.message);
    // A link made for Jassim must refuse whoever has no key; an open one is not finished.
    if (made && !answer.keyProven) throw new Error("الرابط يفتح بلا مفتاح. اطلب ممن يدير موقعك أن يرفض الطلب إن لم يحمل المفتاح، ثم اختبر مرة أخرى.");
    setPassed(true); setSaid(answer.message);
  });
  const save = () => act(async () => {
    const site = owner!.sites.find((row) => row.hostname === host && row.status === "VERIFIED")!;
    const added = await api(`/connect/partners/${owner!.id}/integrations`, "POST", { siteId: site.id, kind: "API", name: `نظام ${host}: ${["قراءة المنتجات", ...allowed].join("، ")}`.slice(0, 100), mode: "LIVE", allowedPathPrefixes: ["/"], capabilities: ["EXTERNAL_REFERRAL"], endpointUrl: link.trim() });
    await api(`/connect/integrations/${added.id}/credential`, "POST", credential());
    setKey(""); setSaved(true);
  });
  const make = () => edit(() => {
    const own = partners?.flatMap((row) => row.sites).find((site) => site.status === "VERIFIED")?.hostname;
    setMethod("BEARER"); setKey(makeStoreKey()); setMade(true);
    if (host || own) setLink(`https://${host || own}${KEY_PATH}`);
  });
  if (saved) return (
    <section className="ai-surface mt-3 max-w-xl space-y-3 rounded-xl border border-border bg-card p-4 text-sm" data-testid="connect-key-saved">
      <p className="font-bold">حُفظ الرابط والمفتاح مشفّرين</p>
      <p>يراجع جاسم الربط أولًا. بعد الموافقة تفتح أنت كل صلاحية بنفسك من «خدمات شركتي»: قراءة المنتجات{allowed.map((name) => `، ${name}`).join("")}.</p>
      <Button disabled={!onSend} onClick={() => onSend?.("خدمات شركتي")}>افتح خدمات شركتي</Button>
    </section>
  );
  return (
    <section className="ai-surface mt-3 max-w-xl rounded-xl border border-border bg-card p-4 text-sm" aria-label="ربط المتجر بمفتاح" data-testid="connect-key-card">
      <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void test(); }}>
        <div><h3 className="text-base font-bold">رابط الـAPI والمفتاح</h3><p className="mt-1 text-muted-foreground">{made ? "أنشأ جاسم المفتاح. ضعه في موقعك، ثم اختبر." : "تجدهما في إعدادات متجرك تحت API أو «المطوّرون»."}</p></div>
        {!made && <div className="space-y-2 rounded-lg border p-3">
          <p>موقعك مبني خصيصًا وليس فيه مفاتيح؟</p>
          <Button type="button" variant="secondary" disabled={!partners} onClick={make} data-testid="connect-key-make">أنشئ لي مفتاحًا</Button>
        </div>}
        {made && <div className="space-y-3 rounded-lg border p-3" data-testid="connect-key-made">
          <ol className="list-decimal space-y-3 ps-5">
            <li>انسخ المفتاح الآن. لن يظهر بعد إغلاق البطاقة.
              <code dir="ltr" className="my-2 block break-all rounded bg-muted p-2 text-start" data-testid="connect-key-value">{key}</code>
              <CopyButton text={key} label="انسخ المفتاح" testId="connect-key-copy" /></li>
            <li>ضعه في إعدادات موقعك السرية باسم <bdi dir="ltr"><code>JASSIM_KEY</code></bdi>. في Replit افتح Secrets.</li>
            <li>أرسل هذه التعليمات لمن بنى موقعك، أو الصقها في أداة البناء. ليس فيها المفتاح.
              <span className="mt-2 block"><CopyButton text={DEVELOPER_NOTE} label="انسخ التعليمات" testId="connect-key-note" /></span></li>
            <li>انشر الموقع، ثم اكتب رابطه تحت واضغط «اختبار».</li>
          </ol>
          <Button type="button" variant="ghost" onClick={() => edit(() => { setMade(false); setKey(""); })} data-testid="connect-key-own">عندي مفتاح من متجري</Button>
        </div>}
        <label className="block font-medium">رابط الـAPI
          <input required type="url" dir="ltr" maxLength={500} autoComplete="off" className={field} placeholder="https://mystore.com/api/products" value={link} onChange={(event) => edit(() => setLink(event.target.value))} data-testid="connect-key-link" />
        </label>
        {!made && <label className="block font-medium">نوع المفتاح
          <select className={field} value={method} onChange={(event) => edit(() => { setMethod(event.target.value as Method); setKey(""); })} data-testid="connect-key-method">
            <option value="BEARER">رمز واحد (Token)</option><option value="API_KEY_HEADER">مفتاح X-API-Key</option><option value="BASIC">مفتاحان: Key وSecret (مثل ووكومرس)</option>
          </select>
        </label>}
        {method === "BASIC" && <label className="block font-medium">Key<input required dir="ltr" maxLength={256} autoComplete="off" className={field} value={user} onChange={(event) => edit(() => setUser(event.target.value))} data-testid="connect-key-user" /></label>}
        {!made && <label className="block font-medium">{method === "BASIC" ? "Secret" : "المفتاح"}<input required type="password" dir="ltr" maxLength={1024} autoComplete="off" className={field} value={key} onChange={(event) => edit(() => setKey(event.target.value))} data-testid="connect-key-secret" /></label>}
        <fieldset><legend className="font-medium">ماذا تريد من جاسم؟</legend>
          <label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked disabled />قراءة المنتجات والأسعار</label>
          {["استقبال الطلبات", "تحديث المخزون"].map((name) => <label key={name} className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={allowed.includes(name)} onChange={(event) => setAllowed(event.target.checked ? [...allowed, name] : allowed.filter((row) => row !== name))} />{name}</label>)}
          <p className="text-xs text-muted-foreground">لا يُفتح شيء الآن. توافق على كل صلاحية بعد المراجعة.</p>
        </fieldset>
        {error && <p role="alert" className="text-destructive" data-testid="connect-key-error">{error}</p>}
        {said && <p role="status" className="font-medium" data-testid="connect-key-result">{said}</p>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant={passed ? "secondary" : "primary"} disabled={busy} data-testid="connect-key-test">{busy ? "لحظة…" : "اختبار"}</Button>
          {passed && owner && <Button disabled={busy} onClick={() => void save()} data-testid="connect-key-save">احفظ واربط</Button>}
        </div>
        {passed && !owner && partners && <div className="space-y-2" data-testid="connect-key-prove">
          <p>قبل الحفظ نثبت أن <bdi dir="ltr">{host}</bdi> لك. {made ? "لم يُحفظ المفتاح. احتفظ به، والصقه في خانة «المفتاح» بعد الإثبات." : "لم يُحفظ المفتاح، وستضعه مرة أخرى بعد الإثبات."}</p>
          <Button type="button" disabled={!onSend} onClick={() => onSend?.(`تابع ربط ${host}`)}>أثبت أن المتجر لي</Button>
        </div>}
      </form>
    </section>
  );
}
