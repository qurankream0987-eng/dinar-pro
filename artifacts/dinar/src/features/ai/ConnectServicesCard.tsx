import { useCallback, useEffect, useState } from "react";
import { api } from "@/account/Account";
import { Button } from "@/ui/Button";
import { ConnectServices, ConnectServiceTools } from "@/features/ConnectServices";

/**
 * «خدمات شركتي» in the conversation: a company adds a service, keeps its key, reads its tools and opens them to
 * customers, all in this card. It reads the owner's own records live; the message stores nothing about them, and
 * the key goes from its field to the server's vault, never into the conversation.
 */
type Partner = {
  id: string; displayName: string; role: "OWNER" | "STAFF";
  sites: { id: string; hostname: string; status: string }[];
  integrations: { id: string; name: string; kind: string; mode: string; status: string; endpointUrl?: string | null; revision: number }[];
};

export function ConnectServicesCard({ onSend }: { onSend?: (message: string) => void }) {
  const [partners, setPartners] = useState<Partner[]>();
  const [chosen, setChosen] = useState(""), [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const load = useCallback(async () => setPartners(((await api("/connect/partners")) as Partner[]).filter((row) => row.role === "OWNER")), []);
  useEffect(() => { void load().catch((cause) => setError(cause.message)); }, [load]);
  const run = async <T,>(work: () => Promise<T>, success: string | ((value: T) => string)) => {
    if (busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await work();
      await load();
      setMessage(typeof success === "function" ? success(result) : success);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر إتمام الخطوة"); } finally { setBusy(false); }
  };
  const partner = partners?.find((row) => row.id === chosen) ?? partners?.find((row) => row.sites.some((site) => site.status === "VERIFIED")) ?? partners?.[0];
  const services = (partner?.integrations ?? []).filter((row) => row.kind === "API" && row.mode === "LIVE" && ["PENDING_REVIEW", "APPROVED", "SUSPENDED"].includes(row.status));
  const proven = partner?.sites.some((site) => site.status === "VERIFIED");
  return (
    <section className="ai-surface mt-3 max-w-xl space-y-3 text-sm" aria-label="خدمات شركتك داخل جاسم" data-testid="connect-services-card">
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {!partners && !error && <p role="status">جارٍ تحميل خدماتك…</p>}
      {partners && !proven && (
        <div className="space-y-2" data-testid="connect-services-needs-site">
          <p>تبدأ خدمات شركتك بإثبات ملكية موقعها، ويتم ذلك هنا في المحادثة.</p>
          <Button disabled={!onSend} onClick={() => onSend?.("عندي شركة توصيل وأريد أربطها")}>ابدأ بربط الموقع</Button>
        </div>
      )}
      {partner && proven && <>
        {partners!.length > 1 && (
          <label className="block">النشاط
            <select className="min-h-11 w-full rounded-lg border bg-background px-3 py-2 text-foreground" value={partner.id} onChange={(event) => setChosen(event.target.value)}>
              {partners!.map((row) => <option key={row.id} value={row.id}>{row.displayName}</option>)}
            </select>
          </label>
        )}
        {message && <p role="status">{message}</p>}
        {services.map((row) => (
          <article key={row.id} className="space-y-2 rounded-2xl border border-border/85 bg-card/95 p-3" data-testid="connect-service" data-status={row.status}>
            <h3 className="font-bold">{row.name}</h3>
            {row.status === "APPROVED" ? <ConnectServiceTools integrationId={row.id} partnerId={partner.id} revision={row.revision} manual={!row.endpointUrl} />
              : row.status === "SUSPENDED" ? <p role="status">هذه الخدمة موقوفة مؤقتًا.</p>
              : <>
                <p role="status">بانتظار مراجعة جاسم. بعد الاعتماد تظهر هنا خطوات ربط خدمتك.</p>
                <Button variant="secondary" disabled={busy} data-testid="connect-services-refresh" onClick={() => void run(async () => undefined, "حُدّثت الحالة.")}>حدّث الحالة</Button>
              </>}
          </article>
        ))}
        {services.length
          ? <details><summary className="min-h-11 cursor-pointer py-2 font-medium" data-testid="connect-services-another">أضف خدمة أخرى</summary><ConnectServices partnerId={partner.id} sites={partner.sites} busy={busy} run={run} /></details>
          : <ConnectServices partnerId={partner.id} sites={partner.sites} busy={busy} run={run} />}
      </>}
    </section>
  );
}
