import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { api } from "@/account/Account";
import { Button } from "@/ui/Button";
import { ConnectAgreements } from "@/features/ConnectAgreements";
import { ConnectCatalogSources } from "@/features/ConnectCatalogSources";
import { ConnectDashboard } from "@/features/ConnectDashboard";
import { ConnectImport } from "@/features/ConnectImport";
import { ConnectModePanel } from "@/features/ConnectMode";
import { ConnectReadOnlyCatalog, ConnectTeam } from "@/features/ConnectTeam";
import type { ConnectOwnPartner } from "@/features/connect-own-partner";
import { CONNECT_STORE_SECTIONS, type ConnectStoreSection } from "./connect-store-section";

/**
 * A connected business run from the conversation: its catalog and imports, how customers buy, its
 * agreements, reports and team. Everything is read live from the server under the signed-in account;
 * the message holds only which section was asked for.
 */
export function ConnectStoreCard({ section }: { section: ConnectStoreSection }) {
  const [partners, setPartners] = useState<ConnectOwnPartner[]>();
  const [chosen, setChosen] = useState(""), [tab, setTab] = useState(section);
  const [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState(""), [version, setVersion] = useState(0);
  const load = useCallback(async () => setPartners((await api("/connect/partners")) as ConnectOwnPartner[]), []);
  useEffect(() => { void load().catch((cause) => setError(cause.message)); }, [load]);
  const run = async <T,>(work: () => Promise<T>, success: string | ((value: T) => string)) => {
    if (busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const result = await work();
      await load();
      setVersion((value) => value + 1);
      setMessage(typeof success === "function" ? success(result) : success);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "تعذر إتمام الخطوة"); } finally { setBusy(false); }
  };
  const partner = partners?.find((row) => row.id === chosen) ?? partners?.[0];
  const staff = partner?.role === "STAFF";
  // Staff see only what the owner opened to them; the server refuses the rest anyway.
  const tabs = CONNECT_STORE_SECTIONS.filter(([key]) => !staff || (key === "CATALOG" && partner.allowedScopes.includes("CATALOG_READ")) || (key === "REPORTS" && partner.allowedScopes.includes("REPORTS_READ")));
  const active = tabs.some(([key]) => key === tab) ? tab : tabs[0]?.[0];
  return (
    <section className="ai-surface mt-3 max-w-2xl min-w-0 space-y-3 text-sm" aria-label="إدارة نشاطك في جاسم كونكت" data-testid="connect-store-card">
      {error && <p role="alert" className="text-destructive">{error}</p>}
      {!partners && !error && <p role="status">جارٍ تحميل نشاطك…</p>}
      {partners?.length === 0 && <p data-testid="connect-store-empty">لا يوجد نشاط مسجّل لك في جاسم كونكت. <Link href="/connect" className="font-semibold text-primary underline">سجّل نشاطك مجانًا</Link></p>}
      {partner && <>
        {partners!.length > 1 && (
          <label className="block">النشاط
            <select className="min-h-11 w-full rounded-lg border bg-background px-3 py-2 text-foreground" value={partner.id} onChange={(event) => { setChosen(event.target.value); setMessage(""); setError(""); }}>
              {partners!.map((row) => <option key={row.id} value={row.id}>{row.displayName}</option>)}
            </select>
          </label>
        )}
        {staff && <p role="status">وصول موظف للقراءة فقط؛ إدارة الربط والمفاتيح للمالك.</p>}
        <div className="flex flex-wrap gap-2" role="group" aria-label="أقسام النشاط">
          {tabs.map(([key, label]) => <Button key={key} size="sm" variant={key === active ? "primary" : "secondary"} aria-pressed={key === active} onClick={() => { setTab(key); setMessage(""); setError(""); }} data-testid={`connect-store-tab-${key}`}>{label}</Button>)}
        </div>
        {message && <p role="status">{message}</p>}
        <div key={partner.id} className="min-w-0 space-y-3 [overflow-wrap:anywhere]">
          {active === "CATALOG" && (staff ? <ConnectReadOnlyCatalog partnerId={partner.id} /> : <>
            <ConnectImport key={version} partnerId={partner.id} />
            <ConnectCatalogSources partner={partner} busy={busy} run={run} />
          </>)}
          {active === "MODE" && <ConnectModePanel partner={partner} busy={busy} run={run} />}
          {active === "AGREEMENTS" && <ConnectAgreements partnerId={partner.id} />}
          {active === "REPORTS" && <ConnectDashboard partnerId={partner.id} />}
          {active === "TEAM" && <ConnectTeam partnerId={partner.id} />}
        </div>
      </>}
    </section>
  );
}
