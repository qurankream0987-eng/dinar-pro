import { useCallback, useEffect, useState } from "react";
import { api } from "@/account/Account";
import { Button } from "@/ui/Button";

/**
 * A company's own services inside Jassim (delivery, bookings, requests): the owner connects their
 * system, or takes requests by link when they have none, and opens each service to customers. The
 * server decides every step; nothing is usable before Jassim's review and the owner's consent.
 */
type Site = { id: string; hostname: string; status: string };
type Run = <T>(work: () => Promise<T>, success: string | ((value: T) => string)) => Promise<void>;
type Property = { type?: string; enum?: unknown[]; properties?: Record<string, Property> };
type Tool = {
  id: string; name: string; capability: string; access: "READ" | "WRITE"; status: string; digest: string; openToCustomers: boolean;
  operation: { protocol?: string; method?: string; path?: string; inputSchema?: { properties?: Record<string, Property>; required?: string[] } } | null;
};
type State = { lifecycle: string; verificationFailure: string | null; credential: { sealed: boolean }; grantedCapabilities: string[] | null; kind: { kind: string; source: string } | null; tools: Tool[] };

const field = "min-h-11 w-full rounded-lg border bg-background px-3 py-2 text-foreground focus-visible:outline-2 focus-visible:outline-offset-2";
const CAPABILITIES: Record<string, string> = {
  READ: "قراءة الخدمات والأسعار", SEARCH: "البحث", DISCOVER: "الاستكشاف", OBSERVE: "متابعة الحالة", TRACK: "التتبع", CREATE: "تقديم طلب", UPDATE: "تعديل طلب",
  DELETE: "حذف", BOOK: "الحجز", SCHEDULE: "تحديد موعد", MESSAGE: "مراسلة النشاط", PAY: "الدفع لدى النشاط", REFUND: "الاسترداد", CANCEL: "الإلغاء",
};
const KINDS: [string, string][] = [["DELIVERY", "توصيل وشحن"], ["RIDE", "نقل أشخاص"], ["FOOD", "مطعم وطعام"], ["BOOKING", "حجوزات ومواعيد"], ["RETAIL", "متجر"], ["SERVICE", "خدمات"], ["OTHER", "أخرى"]];

/** The fields the company receives, by name; a request body is opened so the consent hides nothing. */
const fieldsOf = (properties: Record<string, Property> = {}): string[] =>
  [...new Set(Object.entries(properties).flatMap(([key, value]) => (value.properties ? fieldsOf(value.properties) : [key])))];

export function ConnectServices({ partnerId, sites, busy, run }: { partnerId: string; sites: Site[]; busy: boolean; run: Run }) {
  const verified = sites.filter((site) => site.status === "VERIFIED");
  const [hasSystem, setHasSystem] = useState(true);
  const [siteId, setSiteId] = useState(""), [endpoint, setEndpoint] = useState(""), [name, setName] = useState("");
  const chosen = siteId || verified[0]?.id || "";
  return (
    <section className="space-y-3 rounded-2xl border border-border/85 bg-card/95 p-4 md:p-5" data-testid="connect-services">
      <h2 className="font-bold">خدمات شركتك داخل جاسم</h2>
      <p>لشركات التوصيل والحجوزات والخدمات: يقترح جاسم خدمتك في المحادثة، ويرسل لك الطلب بعد تأكيد الزبون. الدفع يبقى بينك وبين الزبون.</p>
      {!verified.length ? <p role="status">أثبت ملكية موقعك أولًا في القسم أعلاه، ثم أضف خدماتك هنا.</p> : (
        <form className="space-y-3" onSubmit={(event) => {
          event.preventDefault();
          void run(() => api(`/connect/partners/${partnerId}/integrations`, "POST", {
            siteId: chosen, kind: "API", name: name.trim(), mode: "LIVE", allowedPathPrefixes: ["/"],
            // A connector with no address of its own is accepted only when it may receive data.
            capabilities: hasSystem ? ["EXTERNAL_REFERRAL"] : ["CATALOG_IMPORT", "EXTERNAL_REFERRAL"],
            ...(hasSystem ? { endpointUrl: endpoint.trim() } : {}),
          }), "أُرسلت خدمتك لمراجعة جاسم. بعد الاعتماد تكمل الربط من القائمة أدناه.");
        }}>
          <fieldset className="space-y-2"><legend className="mb-1">كيف تستقبل الطلبات؟</legend>
            <label className="flex min-h-11 items-center gap-2"><input type="radio" name="connect-system" checked={hasSystem} onChange={() => setHasSystem(true)} />لدينا نظام له واجهة API</label>
            <label className="flex min-h-11 items-center gap-2"><input type="radio" name="connect-system" checked={!hasSystem} onChange={() => setHasSystem(false)} data-testid="connect-service-no-system" />ليس لدينا نظام: أرسلوا كل طلب برابط أردّ عليه</label>
          </fieldset>
          {verified.length > 1 && <label className="block">الموقع<select className={field} value={chosen} onChange={(event) => setSiteId(event.target.value)}>{verified.map((site) => <option key={site.id} value={site.id}>{site.hostname}</option>)}</select></label>}
          <label className="block">اسم الخدمة<input required minLength={2} maxLength={100} className={field} value={name} placeholder="توصيل الطرود" onChange={(event) => setName(event.target.value)} data-testid="connect-service-name" /></label>
          {hasSystem && <label className="block">عنوان واجهة النظام<input required type="url" dir="ltr" maxLength={500} className={field} value={endpoint} placeholder={`https://${verified.find((site) => site.id === chosen)?.hostname}/api`} onChange={(event) => setEndpoint(event.target.value)} data-testid="connect-service-endpoint" /></label>}
          <Button type="submit" disabled={busy} data-testid="connect-service-submit">أرسل للمراجعة</Button>
        </form>
      )}
    </section>
  );
}

export function ConnectServiceTools({ integrationId, partnerId, revision, manual }: { integrationId: string; partnerId: string; revision: number; manual: boolean }) {
  const path = `/connect/integrations/${integrationId}`;
  const [state, setState] = useState<State | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const [method, setMethod] = useState<"BEARER" | "API_KEY_HEADER" | "BASIC">("BEARER"), [secret, setSecret] = useState(""), [username, setUsername] = useState("");
  const [document, setDocument] = useState(""), [link, setLink] = useState(""), [probe, setProbe] = useState<Record<string, string>>({}), [probeTool, setProbeTool] = useState("");
  const load = useCallback(async () => setState(await api(`${path}/api-tools`)), [path]);
  useEffect(() => { void load().catch((cause) => setError(cause.message)); }, [load, revision]);
  const act = async (work: () => Promise<string>) => {
    if (busy) return;
    setBusy(true); setError(""); setMessage("");
    try { const said = await work(); await load(); setMessage(said); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر إتمام الخطوة"); await load().catch(() => undefined); }
    finally { setBusy(false); }
  };
  if (!state) return error ? <p role="alert">{error}</p> : <p role="status">جارٍ تحميل خدماتك…</p>;
  const tools = state.tools.filter((tool) => tool.status !== "REVOKED");
  const verified = state.lifecycle === "VERIFIED";
  const open = tools.filter((tool) => tool.openToCustomers && tool.status === "AUTHORIZED");
  const readers = tools.filter((tool) => tool.access === "READ" && tool.status === "AUTHORIZED");
  const reader = readers.find((tool) => tool.id === probeTool) ?? readers[0];
  const needs = Object.entries(reader?.operation?.inputSchema?.properties ?? {}).filter(([key]) => reader?.operation?.inputSchema?.required?.includes(key));
  const setOpen = (tool: Tool, wanted: boolean) => act(async () => {
    if (wanted) {
      // The consent names exactly the operation shown here: the digest fails if it changed since.
      if (tool.status !== "AUTHORIZED") await api(`${path}/api-tools/${tool.id}/authorize`, "POST", { reviewedDigest: tool.digest });
      const granted = [...new Set([...(state.grantedCapabilities ?? []), tool.capability])];
      if (granted.length !== (state.grantedCapabilities ?? []).length) await api(`${path}/capabilities`, "POST", { capabilities: granted });
    }
    await api(`${path}/api-tools/${tool.id}/customer-access`, "POST", { open: wanted });
    return wanted ? "وافقت على فتح هذه الخدمة للزبائن." : "أُغلقت هذه الخدمة أمام الزبائن.";
  });
  return (
    <section className="space-y-4 rounded-lg border p-3" aria-label="خدمات الشركة داخل جاسم" data-testid="connect-service-tools">
      <p className="font-bold" role="status" data-testid="connect-service-state" data-ready={verified && open.length > 0 ? "true" : "false"}>
        {verified && open.length ? "خدمتك تعمل: يستخدمها جاسم مع الزبائن الآن." : "لم تكتمل بعد: أكمل الخطوات التالية."}
      </p>
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {message && <p role="status">{message}</p>}

      <label className="block">نوع خدمتك
        <select className={field} disabled={busy} value={state.kind?.kind ?? "OTHER"} data-testid="connect-service-kind" onChange={(event) => { const kind = event.target.value; void act(async () => { await api(`/connect/partners/${partnerId}/kind`, "POST", { kind }); return "حُفظ نوع الخدمة."; }); }}>
          {KINDS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {state.kind?.kind !== "DELIVERY" && <p className="text-sm text-muted-foreground">ليقترحك جاسم موصّلًا في بطاقات الطلبات اختر «توصيل وشحن».</p>}

      {manual ? (
        <div className="space-y-2">
          <h4 className="font-bold">1. جرّب استقبال رابط</h4>
          {verified ? <p>الاستقبال بالرابط مفعّل. يصلك كل طلب برابطه في محادثتك مع جاسم.</p> : <>
            <p>افتح رابط التجربة واضغط «قبول» ليعرف جاسم أنك تستقبل الطلبات.</p>
            <Button disabled={busy} data-testid="connect-service-manual" onClick={() => void act(async () => { const made = await api(`${path}/manual/setup`, "POST", {}); setLink(made.verificationLink); return "رابط التجربة جاهز."; })}>أنشئ رابط التجربة</Button>
            {link && <a className="ms-3 inline-flex min-h-11 items-center underline" href={link} target="_blank" rel="noopener noreferrer" data-testid="connect-service-manual-link">افتح رابط التجربة</a>}
            {link && <Button variant="secondary" disabled={busy} data-testid="connect-service-refresh" onClick={() => void act(async () => "حُدّثت الحالة.")}>تحقّقت، حدّث الحالة</Button>}
          </>}
        </div>
      ) : <>
        <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault();
          void act(async () => {
            await api(`${path}/credential`, "POST", method === "BEARER" ? { method, token: secret.trim() } : method === "BASIC" ? { method, username: username.trim(), password: secret } : { method, headerName: "x-api-key", value: secret.trim() });
            setSecret(""); setUsername("");
            return "حُفظ المفتاح مشفّرًا. لن يُعرض مرة أخرى.";
          });
        }}>
          <h4 className="font-bold">1. مفتاح نظامك</h4>
          <p>{state.credential.sealed ? "المفتاح محفوظ ومشفّر. إدخال مفتاح جديد يستبدله ويحتاج تجربة الاتصال من جديد." : "ضع المفتاح الذي يصدره نظامك لجاسم. لا تكتبه في المحادثة."}</p>
          <label className="block">طريقة المفتاح<select className={field} value={method} onChange={(event) => setMethod(event.target.value as typeof method)}><option value="BEARER">رمز Bearer</option><option value="API_KEY_HEADER">مفتاح في x-api-key</option><option value="BASIC">اسم مستخدم وكلمة سر</option></select></label>
          {method === "BASIC" && <label className="block">اسم المستخدم<input required dir="ltr" autoComplete="off" className={field} value={username} onChange={(event) => setUsername(event.target.value)} /></label>}
          <label className="block">{method === "BASIC" ? "كلمة السر" : "المفتاح"}<input required type="password" dir="ltr" autoComplete="off" className={field} value={secret} onChange={(event) => setSecret(event.target.value)} data-testid="connect-service-key" /></label>
          <Button type="submit" disabled={busy} variant={state.credential.sealed ? "secondary" : "primary"} data-testid="connect-service-key-save">احفظ المفتاح</Button>
        </form>
        <div className="space-y-2">
          <h4 className="font-bold">2. اقرأ خدمات نظامك</h4>
          <p>يقرأ جاسم وصف واجهتك (OpenAPI) من موقعك. القراءة لا تفتح شيئًا للزبائن.</p>
          <div className="flex flex-wrap gap-2">
            <Button disabled={busy} variant={tools.length ? "secondary" : "primary"} data-testid="connect-service-discover" onClick={() => void act(async () => { const found = await api(`${path}/api-tools`, "POST", { source: "DISCOVER" }); return `قرأ جاسم خدمات نظامك. الجديد: ${found.discovered}.`; })}>اقرأ من موقعي</Button>
            <Button disabled={busy} variant="secondary" onClick={() => void act(async () => { const found = await api(`${path}/api-tools`, "POST", { source: "MCP" }); return `قرأ جاسم أدوات خادم MCP. الجديد: ${found.discovered}.`; })}>نظامنا خادم MCP</Button>
          </div>
          <details><summary className="min-h-11 cursor-pointer py-2">ألصق وصف OpenAPI بنفسك</summary>
            <label className="block">وصف OpenAPI 3 بصيغة JSON<textarea dir="ltr" rows={5} className={field} value={document} onChange={(event) => setDocument(event.target.value)} data-testid="connect-service-document" /></label>
            <Button variant="secondary" disabled={busy || !document.trim()} onClick={() => void act(async () => {
              let parsed: unknown;
              try { parsed = JSON.parse(document); } catch { throw new Error("النص ليس JSON صالحًا"); }
              const found = await api(`${path}/api-tools`, "POST", { source: "OPENAPI", document: parsed }); setDocument("");
              return `قُرئ الوصف. الجديد: ${found.discovered}.`;
            })}>اقرأ هذا الوصف</Button>
          </details>
        </div>
      </>}

      {tools.length > 0 && <div className="space-y-2">
        <h4 className="font-bold">{manual ? "2" : "3"}. وافق على ما يستخدمه الزبائن</h4>
        <p>افتح فقط ما تريده. كل طلب يُرسل إليك يحتاج تأكيد الزبون أولًا.</p>
        <ul className="space-y-2">{tools.map((tool) => (
          <li key={tool.id} className="space-y-2 rounded-lg border p-3" data-testid="connect-service-tool" data-open={tool.openToCustomers ? "true" : "false"}>
            <p className="font-medium">{CAPABILITIES[tool.capability] ?? tool.capability}{tool.access === "READ" ? " — قراءة فقط" : ""}</p>
            <p dir="ltr" className="break-all text-end text-sm text-muted-foreground">{tool.operation?.method ? `${tool.operation.method} ${tool.operation.path} · ` : ""}{tool.name}</p>
            {fieldsOf(tool.operation?.inputSchema?.properties).length > 0 && <p className="break-words text-sm text-muted-foreground">يرسل إليها: <bdi dir="ltr">{fieldsOf(tool.operation?.inputSchema?.properties).join(", ")}</bdi></p>}
            <Button variant={tool.openToCustomers ? "danger-soft" : "primary"} disabled={busy} data-testid={`connect-service-open-${tool.name}`} onClick={() => void setOpen(tool, !tool.openToCustomers)}>{tool.openToCustomers ? "أغلقها أمام الزبائن" : "أوافق وافتحها للزبائن"}</Button>
          </li>
        ))}</ul>
      </div>}

      {!manual && !verified && tools.length > 0 && <form className="space-y-2" onSubmit={(event) => {
        event.preventDefault();
        if (!reader) return;
        void act(async () => {
          const args = Object.fromEntries(needs.map(([key, property]) => [key, property.type === "number" || property.type === "integer" ? Number(probe[key]) : property.type === "boolean" ? probe[key] === "true" : probe[key] ?? ""]));
          const answer = await api(`${path}/verify`, "POST", { toolId: reader.id, arguments: args });
          if (!answer.verified) throw new Error("لم يقبل نظامك الاتصال. تأكد من المفتاح والعنوان ثم أعد التجربة.");
          return "نجح الاتصال بنظامك.";
        });
      }}>
        <h4 className="font-bold">4. جرّب الاتصال</h4>
        {!state.credential.sealed ? <p>احفظ المفتاح أولًا.</p> : !reader ? <p>وافق أولًا على خدمة قراءة واحدة على الأقل، مثل الأسعار أو التتبع. التجربة تقرأ فقط ولا ترسل طلبًا.</p> : <>
          {readers.length > 1 && <label className="block">الخدمة<select className={field} value={reader.id} onChange={(event) => setProbeTool(event.target.value)}>{readers.map((tool) => <option key={tool.id} value={tool.id}>{CAPABILITIES[tool.capability]} · {tool.name}</option>)}</select></label>}
          {needs.map(([key]) => <label key={key} className="block"><span>قيمة تجربة لـ <bdi dir="ltr">{key}</bdi></span><input required className={field} value={probe[key] ?? ""} onChange={(event) => setProbe((old) => ({ ...old, [key]: event.target.value }))} data-testid={`connect-service-probe-${key}`} /></label>)}
          <Button type="submit" disabled={busy} data-testid="connect-service-verify">جرّب الاتصال</Button>
        </>}
        {state.verificationFailure && <p className="text-sm">آخر تجربة لم تنجح: <code dir="ltr">{state.verificationFailure}</code></p>}
      </form>}
    </section>
  );
}
