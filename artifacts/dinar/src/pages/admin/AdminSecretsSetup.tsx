/**
 * JassimAI Integration & Secrets Setup (owner only). Values are typed into uncontrolled,
 * masked inputs, sent once over the authenticated API, and the inputs are cleared right after a
 * successful install. Nothing here is stored in localStorage/sessionStorage or React Query cache.
 */
import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, RefreshCw, ShieldCheck } from "lucide-react";
import { api } from "@/account/Account";
import { Button } from "@/ui/Button";
import { ErrorState, InlineAlert, Skeleton, StatusBadge } from "@/ui/Feedback";
import { Card, PageHeader } from "@/ui/Layout";

type Field = { name: string; label: string; kind: "secret" | "public" | "config"; required: boolean; options?: string[]; format?: string; buildTime?: boolean; expectedPrefix?: string; installed: boolean; running: boolean };
type Integration = {
  id: string; provider: string; purpose: string; status: "CONFIGURABLE" | "DEFERRED" | "NOT_IMPLEMENTED" | "NOT_OFFERED";
  need: string; cost: string; codeRefs: string[]; callbacks: string[]; notes: string[]; lockedNames: string[]; planned?: boolean; canVerify: boolean;
  fields: Field[]; state: string | null; lastFailure: { code: string; at: string } | null;
  lastVerification: { ok: boolean; at: string; detail: string; current: boolean } | null;
};
type Payload = { target: { projectId: string; environmentId: string; serviceId: string; serviceName: string; environmentName: string; runtimeCheck: string }; railwayError: string | null; integrations: Integration[] };

const STATE: Record<string, { label: string; tone: "neutral" | "info" | "warning" | "success" | "danger" | "primary" }> = {
  NOT_CONFIGURED: { label: "غير مُعدّ", tone: "neutral" },
  INPUT_RECEIVED: { label: "تم استلام الإدخال", tone: "info" },
  INSTALLATION_PENDING: { label: "جارٍ التثبيت", tone: "info" },
  INSTALLED_IN_ACCEPTANCE: { label: "مثبّت في Acceptance — بانتظار إعادة النشر", tone: "warning" },
  CONFIGURED_NOT_VERIFIED: { label: "مُعدّ ويعمل — لم يُفحص مع المزوّد", tone: "primary" },
  VERIFIED: { label: "تم الفحص مع المزوّد", tone: "success" },
  CONFIGURATION_FAILED: { label: "فشل الإعداد", tone: "danger" },
  DEFERRED: { label: "مؤجل بقرار المالك", tone: "neutral" },
  NOT_IMPLEMENTED: { label: "غير منفّذ في الكود", tone: "neutral" },
  NOT_OFFERED: { label: "غير مطلوب", tone: "neutral" },
};
const COST: Record<string, string> = { FREE: "مجاني", FREE_TIER: "خطة مجانية متاحة", PAID: "مدفوع", USAGE: "حسب الاستهلاك" };

function IntegrationCard({ item, environmentId, onChanged }: { item: Integration; environmentId: string; onChanged: () => void }) {
  const form = useRef<HTMLFormElement>(null);
  const [phase, setPhase] = useState<null | "INPUT_RECEIVED" | "INSTALLATION_PENDING">(null);
  const [message, setMessage] = useState<{ tone: "success" | "danger" | "warning" | "info"; text: string } | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState<string[] | null>(null);
  const [verifying, setVerifying] = useState(false);
  const state = phase ?? item.state ?? item.status;
  const badge = STATE[state] ?? STATE.NOT_CONFIGURED;
  const configurable = item.status === "CONFIGURABLE";

  const collect = () => {
    const values: Record<string, string> = {};
    for (const f of item.fields) {
      const el = form.current?.elements.namedItem(f.name) as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | null;
      if (el && el.value.trim()) values[f.name] = el.value;
    }
    return values;
  };
  const review = () => {
    setMessage(null); setFieldErrors({});
    const names = Object.keys(collect());
    if (!names.length) { setMessage({ tone: "warning", text: "أدخل قيمة واحدة على الأقل. الحقول الفارغة تبقى دون تغيير." }); return; }
    setPhase("INPUT_RECEIVED");
    setConfirming(names);
  };
  const install = async () => {
    const values = collect();
    setConfirming(null);
    setPhase("INSTALLATION_PENDING");
    try {
      const r = await api("/admin/secrets-setup/install", "POST", { integrationId: item.id, values, confirmTarget: environmentId });
      form.current?.reset(); // clear every sensitive input after success
      const warn = Object.values(r.warnings ?? {}) as string[];
      setMessage({ tone: "success", text: `ثُبّت ${r.installed.length} متغير في Railway Acceptance. لن تعمل القيم الجديدة حتى إعادة النشر.${r.buildTimeNames?.length ? " قيم VITE_ تحتاج إعادة بناء الواجهة (إعادة النشر تقوم بذلك)." : ""}${warn.length ? ` تنبيه: ${warn.join("؛ ")}` : ""}` });
    } catch (e) {
      const data = (e as { data?: { fieldErrors?: Record<string, string>; code?: string } }).data;
      setFieldErrors(data?.fieldErrors ?? {});
      setMessage({ tone: "danger", text: `${(e as Error).message}${data?.code ? ` (${data.code})` : ""}` });
    } finally {
      setPhase(null);
      onChanged();
    }
  };
  const verify = async () => {
    if (!window.confirm("سيُرسل طلب فحص واحد إلى المزوّد باستخدام القيم العاملة حاليًا. متابعة؟")) return;
    setVerifying(true);
    try {
      const r = await api("/admin/secrets-setup/verify", "POST", { integrationId: item.id, confirm: true });
      setMessage({ tone: r.ok ? "success" : "danger", text: r.detail });
    } catch (e) { setMessage({ tone: "danger", text: (e as Error).message }); }
    finally { setVerifying(false); onChanged(); }
  };

  return (
    <Card testId={`secrets-${item.id}`} className="space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-md font-bold">{item.provider}</h2>
          <p className="text-sm text-muted-foreground">{item.purpose}</p>
          <p className="text-xs text-muted-foreground">{item.need === "REQUIRED" ? "مطلوب لنسخة 1.0" : "اختياري"} · {COST[item.cost] ?? item.cost}</p>
        </div>
        <StatusBadge label={badge.label} tone={badge.tone} testId={`state-${item.id}`} />
      </div>
      {item.notes.map((n) => <p key={n} className="text-xs text-muted-foreground">• {n}</p>)}
      {item.callbacks.map((n) => <p key={n} className="text-xs text-warning">• {n}</p>)}
      {item.planned && <p className="text-xs text-amber-700" data-testid={`secrets-planned-${item.id}`}>يُحفظ المفتاح الآن، ويُقرأ في مرحلة لاحقة (لم يُربط بالكود بعد).</p>}
      {item.lockedNames.length > 0 && <p className="text-xs text-muted-foreground" dir="ltr">read-only: {item.lockedNames.join(", ")}</p>}
      {item.lastFailure && <InlineAlert tone="danger">آخر محاولة فشلت: {item.lastFailure.code}</InlineAlert>}
      {item.lastVerification && (
        <p className={`text-xs ${item.lastVerification.ok ? "text-success" : "text-destructive"}`}>
          آخر فحص: {item.lastVerification.detail}{item.lastVerification.current ? "" : " (القيم تغيّرت بعده)"}
        </p>
      )}
      {configurable && (
        <form ref={form} autoComplete="off" onSubmit={(e) => { e.preventDefault(); review(); }} className="space-y-3">
          {item.fields.map((f) => (
            <label key={f.name} className="block space-y-1">
              <span className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                {f.label}
                <code dir="ltr" className="text-xs text-muted-foreground">{f.name}</code>
                {f.kind === "secret" && <span className="text-xs text-warning">سري</span>}
                {f.buildTime && <span className="text-xs text-info">يُبنى في الواجهة</span>}
                <span className={`text-xs ${f.installed ? "text-success" : "text-muted-foreground"}`}>
                  {f.installed ? (f.running ? "مثبّت ويعمل" : "مثبّت — ينتظر إعادة النشر") : "غير مثبّت"}
                </span>
              </span>
              {f.options ? (
                <select name={f.name} defaultValue="" className="w-full rounded-lg border bg-background px-3 py-2 text-sm" dir="ltr">
                  <option value="">— دون تغيير —</option>
                  {f.options.map((o) => <option key={o} value={o}>{o}</option>)}
                </select>
              ) : f.format === "json-service-account" ? (
                <textarea name={f.name} rows={3} spellCheck={false} autoComplete="off" dir="ltr"
                  placeholder={f.installed ? "مُعدّ — اتركه فارغًا للإبقاء عليه" : "الصق محتوى ملف JSON كاملًا"}
                  className="w-full rounded-lg border bg-background px-3 py-2 font-mono text-xs [-webkit-text-security:disc]" />
              ) : (
                <input name={f.name} type={f.kind === "secret" ? "password" : "text"} autoComplete={f.kind === "secret" ? "new-password" : "off"}
                  spellCheck={false} dir="ltr"
                  placeholder={f.installed ? "مُعدّ — اتركه فارغًا للإبقاء عليه" : f.expectedPrefix ? `${f.expectedPrefix}…` : ""}
                  className="w-full rounded-lg border bg-background px-3 py-2 text-sm" />
              )}
              {fieldErrors[f.name] && <span className="text-xs text-destructive">{fieldErrors[f.name]}</span>}
            </label>
          ))}
          {confirming ? (
            <InlineAlert tone="warning" title="تأكيد التثبيت في Railway Acceptance فقط">
              <p className="text-sm">سيُكتب {confirming.length} متغير في الخدمة <b>jassimai-acceptance-app</b> في بيئة <b>acceptance</b>. Production لن تتأثر. لن يُعاد النشر تلقائيًا.</p>
              <p dir="ltr" className="text-xs">{confirming.join(", ")}</p>
              <div className="mt-2 flex gap-2">
                <Button onClick={install} data-testid={`confirm-install-${item.id}`}>تثبيت الآن</Button>
                <Button variant="secondary" onClick={() => { setConfirming(null); setPhase(null); }}>رجوع</Button>
              </div>
            </InlineAlert>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button type="submit" icon={<KeyRound size={16} />} loading={phase === "INSTALLATION_PENDING"}>مراجعة وتثبيت</Button>
              {item.canVerify && <Button variant="secondary" icon={<ShieldCheck size={16} />} loading={verifying} onClick={verify}>فحص مع المزوّد</Button>}
            </div>
          )}
        </form>
      )}
      {message && <InlineAlert tone={message.tone}>{message.text}</InlineAlert>}
    </Card>
  );
}

export default function AdminSecretsSetup() {
  const qc = useQueryClient();
  const q = useQuery<Payload>({ queryKey: ["secrets-setup"], queryFn: () => api("/admin/secrets-setup"), gcTime: 0, staleTime: 0 });
  const [redeploy, setRedeploy] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["secrets-setup"] });
  if (q.isLoading) return <Skeleton className="h-64" />;
  if (q.isError || !q.data) return <ErrorState title="تعذّر التحميل" body={(q.error as Error)?.message} />;
  const { target, railwayError, integrations } = q.data;
  const groups: [string, Integration[]][] = [
    ["قابلة للإعداد", integrations.filter((i) => i.status === "CONFIGURABLE")],
    ["مؤجلة بقرار المالك — لا تُعدّ من هنا", integrations.filter((i) => i.status === "DEFERRED")],
    ["غير منفذة أو غير مطلوبة", integrations.filter((i) => i.status === "NOT_IMPLEMENTED" || i.status === "NOT_OFFERED")],
  ];
  const pending = integrations.some((i) => i.fields.some((f) => f.installed && !f.running));
  const doRedeploy = async () => {
    const phrase = window.prompt("إعادة نشر Acceptance توقف الخدمة لحظات وتحمّل القيم الجديدة. اكتب: REDEPLOY ACCEPTANCE");
    if (phrase !== "REDEPLOY ACCEPTANCE") return;
    try { await api("/admin/secrets-setup/redeploy", "POST", { confirmTarget: target.environmentId, confirmPhrase: phrase }); setRedeploy("طُلبت إعادة النشر. حدّث هذه الصفحة بعد دقيقتين لترى الحالة."); }
    catch (e) { setRedeploy((e as Error).message); }
  };
  return (
    <div dir="rtl" className="mx-auto max-w-3xl space-y-4 p-4" data-testid="secrets-setup-page">
      <PageHeader title="JassimAI Integration & Secrets Setup" subtitle="إدخال المفاتيح وتثبيتها في Railway Acceptance فقط" />
      <Card className="space-y-1 text-sm">
        <p>الهدف: <b>{target.serviceName}</b> · بيئة <b>{target.environmentName}</b></p>
        <p dir="ltr" className="text-xs text-muted-foreground">project {target.projectId} · env {target.environmentId} · service {target.serviceId}</p>
        <p>فحص البيئة: {target.runtimeCheck === "OK" ? <span className="text-success">مطابق لـ Acceptance</span> : <span className="text-destructive">متوقف ({target.runtimeCheck})</span>}</p>
        {railwayError && <InlineAlert tone="danger">تعذّرت قراءة Railway: {railwayError}</InlineAlert>}
        <p className="text-xs text-muted-foreground">لا تُعرض أي قيمة بعد إرسالها. الحقل الفارغ يعني «دون تغيير».</p>
      </Card>
      {pending && (
        <InlineAlert tone="warning" title="قيم مثبّتة تنتظر إعادة النشر">
          <Button variant="secondary" icon={<RefreshCw size={16} />} onClick={doRedeploy}>إعادة نشر Acceptance</Button>
          {redeploy && <p className="mt-2 text-sm">{redeploy}</p>}
        </InlineAlert>
      )}
      {groups.map(([title, items]) => items.length > 0 && (
        <section key={title} className="space-y-3">
          <h2 className="text-lg font-bold">{title}</h2>
          {items.map((item) => <IntegrationCard key={item.id} item={item} environmentId={target.environmentId} onChanged={refresh} />)}
        </section>
      ))}
    </div>
  );
}
