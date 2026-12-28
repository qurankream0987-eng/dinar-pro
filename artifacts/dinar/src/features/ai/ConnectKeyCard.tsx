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

export function ConnectKeyCard({ onSend }: { onSend?: (message: string) => void }) {
  const [partners, setPartners] = useState<Partner[]>();
  const [link, setLink] = useState(""), [method, setMethod] = useState<Method>("BEARER"), [key, setKey] = useState(""), [user, setUser] = useState("");
  const [allowed, setAllowed] = useState<string[]>([]);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [said, setSaid] = useState(""), [passed, setPassed] = useState(false), [saved, setSaved] = useState(false);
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
    setPassed(true); setSaid(answer.message);
  });
  const save = () => act(async () => {
    const site = owner!.sites.find((row) => row.hostname === host && row.status === "VERIFIED")!;
    const made = await api(`/connect/partners/${owner!.id}/integrations`, "POST", { siteId: site.id, kind: "API", name: `نظام ${host}: ${["قراءة المنتجات", ...allowed].join("، ")}`.slice(0, 100), mode: "LIVE", allowedPathPrefixes: ["/"], capabilities: ["EXTERNAL_REFERRAL"], endpointUrl: link.trim() });
    await api(`/connect/integrations/${made.id}/credential`, "POST", credential());
    setKey(""); setSaved(true);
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
        <div><h3 className="text-base font-bold">رابط الـAPI والمفتاح</h3><p className="mt-1 text-muted-foreground">تجدهما في إعدادات متجرك تحت API أو «المطوّرون».</p></div>
        <label className="block font-medium">رابط الـAPI
          <input required type="url" dir="ltr" maxLength={500} autoComplete="off" className={field} placeholder="https://mystore.com/api/products" value={link} onChange={(event) => edit(() => setLink(event.target.value))} data-testid="connect-key-link" />
        </label>
        <label className="block font-medium">نوع المفتاح
          <select className={field} value={method} onChange={(event) => edit(() => { setMethod(event.target.value as Method); setKey(""); })} data-testid="connect-key-method">
            <option value="BEARER">رمز واحد (Token)</option><option value="API_KEY_HEADER">مفتاح X-API-Key</option><option value="BASIC">مفتاحان: Key وSecret (مثل ووكومرس)</option>
          </select>
        </label>
        {method === "BASIC" && <label className="block font-medium">Key<input required dir="ltr" maxLength={256} autoComplete="off" className={field} value={user} onChange={(event) => edit(() => setUser(event.target.value))} data-testid="connect-key-user" /></label>}
        <label className="block font-medium">{method === "BASIC" ? "Secret" : "المفتاح"}<input required type="password" dir="ltr" maxLength={1024} autoComplete="off" className={field} value={key} onChange={(event) => edit(() => setKey(event.target.value))} data-testid="connect-key-secret" /></label>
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
          <p>قبل الحفظ نثبت أن <bdi dir="ltr">{host}</bdi> لك. لم يُحفظ المفتاح، وستضعه مرة أخرى بعد الإثبات.</p>
          <Button type="button" disabled={!onSend} onClick={() => onSend?.(`تابع ربط ${host}`)}>أثبت أن المتجر لي</Button>
        </div>}
      </form>
    </section>
  );
}
