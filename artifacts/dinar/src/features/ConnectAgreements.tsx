import { useEffect, useState } from "react";
import {
  ConnectAgreementViewSchema,
  type ConnectAgreement,
} from "@workspace/api-zod/connect-platform";
import { api } from "@/account/Account";
import { Button } from "@/ui/Button";
import { ConnectAgreementDetails } from "./ConnectAgreementDetails";
import { diffConnectAgreements } from "./agreement-diff";

export type AgreementRow = {
  id: string;
  version: number;
  termsDigest: string;
  terms: ConnectAgreement;
  accepted: boolean;
  acceptance: { acceptedAt: string } | null;
};

/**
 * Pure presentation renderer for a list of Connect agreements:
 * - Clearly distinguishes accepted versions from versions awaiting owner approval.
 * - Computes and renders field-by-field diffs against the previous version when available.
 * - Preserves the exact server acceptance contract and never mutates server rules.
 */
export function ConnectAgreementsList({
  agreements,
  busy = false,
  error = "",
  message = "",
  selectedId,
  onSelect,
  onAccept,
  dir = "rtl",
}: {
  agreements: AgreementRow[];
  busy?: boolean;
  error?: string;
  message?: string;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onAccept?: (row: AgreementRow) => void;
  dir?: "rtl" | "ltr";
}) {
  const byVersion = new Map<number, AgreementRow>(agreements.map((a) => [a.version, a]));

  return (
    <section
      dir={dir}
      className="min-w-0 space-y-4 rounded-2xl border bg-card p-4 text-card-foreground shadow-sm [overflow-wrap:anywhere]"
      data-testid="connect-agreements-section"
    >
      <header className="space-y-1">
        <h2 className="text-base font-bold">اتفاقيات العمولة المنفصلة</h2>
        <p className="text-xs leading-relaxed text-muted-foreground">
          التسجيل المجاني لا يتطلب قبول عمولة. لا تُحتسب عمولة خارجية دون نسخة شروط مقبولة وتحويل مؤهل موثّق. الاتفاقيات المتاحة هنا بالمحاكاة فقط.
        </p>
      </header>

      {error && (
        <p role="alert" className="rounded-xl border border-red-500/40 bg-red-500/10 p-3 text-xs text-red-700 dark:text-red-300">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-700 dark:text-emerald-300">
          {message}
        </p>
      )}

      {agreements.length === 0 && (
        <p className="rounded-xl border border-dashed border-border p-4 text-center text-sm text-muted-foreground" data-testid="connect-agreements-empty">
          لا توجد اتفاقية مقترحة لهذا الحساب.
        </p>
      )}

      {agreements.map((row) => {
        const previous = byVersion.get(row.version - 1);
        const diffs = previous ? diffConnectAgreements(previous.terms, row.terms) : [];
        const changedKeys = new Set(diffs.map((d) => d.key));

        return (
          <article
            key={row.id}
            data-testid={`agreement-card-v${row.version}`}
            data-accepted={String(row.accepted)}
            className={`space-y-3 rounded-2xl border p-4 ${
              row.accepted
                ? "border-emerald-500/40 bg-emerald-500/[0.03]"
                : "border-amber-500/45 bg-amber-500/[0.04]"
            }`}
          >
            <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-2.5">
              <div>
                <h3 className="text-sm font-bold">النسخة {row.version}</h3>
                <p className="text-[11px] text-muted-foreground">
                  بصمة الشروط: <bdi dir="ltr" className="font-mono">{row.termsDigest.slice(0, 16)}</bdi>
                </p>
              </div>
              <span
                role="status"
                data-testid={`agreement-status-v${row.version}`}
                className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                  row.accepted
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                    : "border-amber-500/45 bg-amber-500/15 text-amber-800 dark:text-amber-200"
                }`}
              >
                {row.accepted ? "متفق عليها ومقبولة" : "بانتظار موافقة المالك"}
              </span>
            </header>

            {diffs.length > 0 && (
              <div
                className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs space-y-2"
                data-testid={`agreement-version-diff-v${row.version}`}
              >
                <p className="font-bold text-foreground">
                  التغييرات مقارنة بالنسخة {row.version - 1} ({diffs.length})
                </p>
                <ul className="space-y-1.5">
                  {diffs.map((item) => (
                    <li key={item.key} className="flex flex-wrap items-baseline gap-1.5">
                      <span className="font-semibold text-foreground">{item.label}:</span>
                      <span className="line-through text-muted-foreground">{item.before}</span>
                      <span aria-hidden>←</span>
                      <span className="font-semibold text-emerald-700 dark:text-emerald-300">{item.after}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <ConnectAgreementDetails terms={row.terms} changedKeys={changedKeys} />

            {row.accepted ? (
              <p
                role="status"
                className="rounded-xl border border-emerald-500/35 bg-emerald-500/10 p-3 text-xs text-emerald-800 dark:text-emerald-200"
              >
                حُفظ دليل القبول في{" "}
                {row.acceptance?.acceptedAt
                  ? new Date(row.acceptance.acceptedAt).toLocaleString("ar")
                  : "سجل الخادم"}
                .
              </p>
            ) : (
              <div className="space-y-2.5 border-t border-border/60 pt-3">
                <label className="flex min-h-11 cursor-pointer items-start gap-2 text-xs leading-relaxed">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-5 shrink-0"
                    disabled={busy}
                    checked={selectedId === row.id}
                    onChange={(e) => onSelect(e.target.checked ? row.id : null)}
                  />
                  <span>
                    قرأت الشروط المعروضة وأختار قبول هذه النسخة بالمحاكاة صراحةً بصفتي مالك النشاط.
                  </span>
                </label>
                {onAccept && (
                  <Button
                    disabled={busy || selectedId !== row.id}
                    onClick={() => onAccept(row)}
                  >
                    تسجيل قبول النسخة {row.version}
                  </Button>
                )}
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}

export function ConnectAgreements({ partnerId }: { partnerId: string }) {
  const [agreements, setAgreements] = useState<AgreementRow[]>([]),
    [selected, setSelected] = useState<string | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    void api(`/connect/partners/${partnerId}/agreements`)
      .then((rows) => {
        if (!active) return;
        setAgreements(
          (Array.isArray(rows) ? rows : []).map((row) =>
            ConnectAgreementViewSchema.parse(row),
          ),
        );
      })
      .catch(() => {
        if (active) setError("تعذر تحميل اتفاقيات الشريك");
      });
    return () => {
      active = false;
    };
  }, [partnerId]);

  const accept = async (row: AgreementRow) => {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      // Server contract (routes/connect.ts → ConnectAgreementAcceptInput): the exact digest the owner
      // read, an explicit accept, and an idempotency key. The answer is a receipt; the rows are re-read.
      const receipt = await api(`/connect/agreements/${row.id}/accept`, "POST", {
        expectedDigest: row.termsDigest,
        accept: true,
        idempotencyKey: crypto.randomUUID(),
      });
      if (receipt?.accepted !== true) throw new Error("تعذر التحقق من دليل القبول");
      const rows = await api(`/connect/partners/${partnerId}/agreements`);
      setAgreements(
        (Array.isArray(rows) ? rows : []).map((item) => ConnectAgreementViewSchema.parse(item)),
      );
      setSelected(null);
      setMessage(
        "سجل الخادم قبولك الصريح لهذه النسخة؛ لا يثبت ذلك تحويلًا أو تسوية مال حقيقي.",
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذر قبول الاتفاقية");
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConnectAgreementsList
      agreements={agreements}
      busy={busy}
      error={error}
      message={message}
      selectedId={selected}
      onSelect={setSelected}
      onAccept={(row) => void accept(row)}
    />
  );
}
