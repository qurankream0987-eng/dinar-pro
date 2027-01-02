import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { api } from "@/account/Account";
import { Button } from "@/ui/Button";
import { ConnectDiagnosticsPanel } from "@/features/ConnectDiagnostics";
import { ConnectCardSandbox } from "@/features/ConnectCardSandbox";
import { ConnectIntro } from "@/features/ConnectIntro";
import { neonLook } from "@/lib/look";
import { ConnectUniversalWizard } from "@/features/ConnectUniversalWizard";
type Partner = {
  role: "OWNER" | "STAFF";
  id: string;
  displayName: string;
  status: string;
  businessVerificationStatus: string;
  sites: { id: string; hostname: string; status: string }[];
};
/** Everything a registered business runs day to day is a card of the one conversation; this page keeps registration and proof. */
const CHAT_CARDS: [string, string][] = [
  ["خدمات شركتك", "خدمات شركتي"],
  ["الكتالوج واستيراد المنتجات", "كتالوج كونكت"],
  ["وضع المشاركة", "وضع المشاركة"],
  ["الاتفاقيات", "اتفاقيات كونكت"],
  ["التقارير", "تقارير كونكت"],
  ["الفريق", "فريق كونكت"],
];
const field =
  "min-h-11 w-full rounded-lg border bg-background px-3 py-2 text-foreground focus-visible:outline-2 focus-visible:outline-offset-2";
export default function ConnectPage() {
  const [partners, setPartners] = useState<Partner[]>([]),
    [businesses, setBusinesses] = useState<
      { id: string; displayName: string }[]
    >([]),
    [selected, setSelected] = useState("");
  const [siteCommand, setSiteCommand] = useState<{ id: string; action: "challenge" | "revoke" } | null>(null);
  const [hostname, setHostname] = useState(""),
    [challenge, setChallenge] = useState<{
      recordName: string;
      value: string;
    } | null>(null),
    [message, setMessage] = useState(""),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [loading, setLoading] = useState(true);
  const reload = useCallback(async () => {
    const [p, b] = await Promise.all([
      api("/connect/partners"),
      api("/business/profiles"),
    ]);
    setPartners(p);
    setBusinesses(b);
    setSelected((old) => old || p[0]?.id || "");
  }, []);
  useEffect(() => {
    let active = true;
    reload()
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [reload]);
  const run = async <T,>(work: () => Promise<T>, success: string | ((value: T) => string)) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await work();
      await reload();
      setMessage(typeof success === "function" ? success(result) : success);
    } catch (e) {
      setError(e instanceof Error ? e.message : "تعذر إتمام الطلب");
    } finally {
      setBusy(false);
    }
  };
  const partner = partners.find((p) => p.id === selected);
  return (
    <main
      dir="rtl"
      className="container-app max-w-3xl space-y-5 py-6"
      data-testid="connect-portal"
    >
      {neonLook ? <ConnectIntro /> : <h1 className="text-2xl font-bold">جاسم Connect — بوابة الشركاء</h1>}
      <p>
        التسجيل والعرض العضوي والإحالة الأساسية مجانية؛ لا يلزم اشتراك جاسم
        Business. أي عمولة تتطلب اتفاقًا منفصلًا مقبولًا وتحويلًا موثّقًا. الربط
        لا يمنح إذنًا للشراء أو التسوية.
      </p>
      <ol id="connect-steps" aria-label="خطوات الربط في جاسم كونيكت" data-testid="connect-onboarding-stepper" className="grid grid-cols-2 gap-2.5 rounded-2xl border border-amber-400/30 bg-card/95 p-3.5 text-xs shadow-[inset_0_1px_0_rgba(255,255,255,0.16),0_12px_28px_-14px_rgba(0,0,0,0.22)] sm:grid-cols-4">
        {[
          { step: "1", title: "الربط السريع", desc: "أضف رابط متجرك أو اختر منصتك" },
          { step: "2", title: "التحقق من الملكية", desc: "تلقائي OAuth أو وسم أو DNS" },
          { step: "3", title: "معاينة البطاقة", desc: "اختبر بطاقة متجرك داخل المحادثة" },
          { step: "4", title: "التفعيل المباشر", desc: "مزامنة الكتالوج والبيع الفوري" },
        ].map((item) => (
          <li key={item.step} className="flex items-start gap-2 rounded-xl border border-border/70 bg-muted/30 p-2.5">
            <span className="num grid size-6 shrink-0 place-items-center rounded-full border border-amber-400/45 bg-amber-500/15 text-[11px] font-extrabold text-amber-600 dark:text-amber-300">
              {item.step}
            </span>
            <div className="min-w-0">
              <p className="font-bold text-foreground">{item.title}</p>
              <p className="mt-0.5 text-[11px] leading-snug text-muted-foreground">{item.desc}</p>
            </div>
          </li>
        ))}
      </ol>
      <ConnectUniversalWizard />
      <ConnectCardSandbox />
      <Link href="/" className="inline-flex items-center gap-1 text-sm font-semibold text-primary underline">
        العودة إلى المحادثة
      </Link>
      {loading && <p role="status">جارٍ تحميل حسابات الشركاء…</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      <section className="space-y-3 rounded-2xl border border-border/85 bg-card/95 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_12px_28px_-14px_rgba(0,0,0,0.18)] md:p-5">
        <h2 className="font-bold">تسجيل نشاط قائم</h2>
        {businesses.length === 0 ? (
          <p>
            لا يوجد لك نشاط تجاري بعد. افتح المحادثة واكتب «سجّل نشاطي التجاري» ثم
            «متجري اسمه …»؛ بعدها أرسل رابط متجرك في المحادثة نفسها لتوثيقه. لا
            ينشئ Connect هوية تجارية ثانية.
          </p>
        ) : (
          <>
          <p>بعد التسجيل اختر من المحادثة أين يشتري زبائنك: من موقعك أو داخل جاسم.</p>
          {businesses.map((b) => (
            <div key={b.id} className="flex flex-wrap items-center gap-3">
              <span>{b.displayName}</span>
              <Button
                variant="secondary"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const p = await api("/connect/partners", "POST", {
                      businessId: b.id,
                      participationMode: "BUY_ON_MERCHANT_WEBSITE",
                    });
                    setSelected(p.id);
                  }, "تم حفظ التسجيل المجاني؛ النشر يتطلب التوثيق والمراجعة.")
                }
                data-testid="connect-register"
              >
                تسجيل مجاني في Connect
              </Button>
            </div>
          ))}
          </>
        )}
      </section>
      {partners.length > 0 && (
        <label className="block">
          النشاط المسجّل
          <select
            className={field}
            value={selected}
            onChange={(e) => {
              setSelected(e.target.value);
              setChallenge(null);
              setSiteCommand(null);
            }}
          >
            {partners.map((p) => (
              <option key={p.id} value={p.id}>
                {p.displayName}
              </option>
            ))}
          </select>
        </label>
      )}
      {partner?.role === "STAFF" && <p role="status">وصول موظف للقراءة فقط: اكتب «كتالوج كونكت» أو «تقارير كونكت» في <Link href={`/ai?ask=${encodeURIComponent("كتالوج كونكت")}`} className="font-semibold text-primary underline">المحادثة</Link>.</p>}
      {partner?.role === "OWNER" && (
        <>
          <ConnectDiagnosticsPanel key={`diagnostics-${partner.id}`} partnerId={partner.id} />
          <section className="space-y-3 rounded-2xl border border-border/85 bg-card/95 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_12px_28px_-14px_rgba(0,0,0,0.18)] md:p-5">
            <h2 className="font-bold">حالة الحساب</h2>
            <p data-testid="connect-partner-status">
              {partner.status} — توثيق النشاط:{" "}
              {partner.businessVerificationStatus}
            </p>
            <Button
              disabled={busy}
              onClick={() =>
                void run(
                  () =>
                    api(`/connect/partners/${partner.id}/submit`, "POST", {}),
                  "أُرسل الحساب للمراجعة المستقلة.",
                )
              }
            >
              إرسال الحساب للمراجعة
            </Button>
          </section>
          <section className="space-y-3 rounded-2xl border border-border/85 bg-card/95 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_12px_28px_-14px_rgba(0,0,0,0.18)] md:p-5">
            <h2 className="font-bold">إثبات ملكية موقعك</h2>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void run(async () => {
                  const s = await api(
                    `/connect/partners/${partner.id}/sites`,
                    "POST",
                    { hostname },
                  );
                  setChallenge(s.challenge);
                  setHostname("");
                }, "أضف سجل TXT الظاهر أدناه ثم تحقق من الموقع.");
              }}
              className="space-y-3"
            >
              <label className="block">
                اسم المضيف
                <input
                  className={field}
                  value={hostname}
                  onChange={(e) => setHostname(e.target.value)}
                  placeholder="shop.example.com"
                  dir="ltr"
                  required
                  maxLength={253}
                />
              </label>
              <Button type="submit" disabled={busy}>
                إنشاء تحدي الملكية
              </Button>
            </form>
            {challenge && (
              <div role="status" className="space-y-2 break-all">
                <p>أضف سجل DNS من نوع TXT خلال 72 ساعة:</p>
                <code dir="ltr" className="block">
                  {challenge.recordName}
                </code>
                <code dir="ltr" className="block">
                  {challenge.value}
                </code>
              </div>
            )}
            {partner.sites.map((s) => (
              <div key={s.id} role="group" aria-label={`موقع ${s.hostname}`} className="flex flex-wrap items-center gap-3">
                <span dir="ltr" className="break-all">
                  {s.hostname} — {s.status}
                </span>
                <Button
                  variant="secondary"
                  disabled={busy || s.status === "REVOKED"}
                  onClick={() =>
                    void run(
                      () => api(`/connect/sites/${s.id}/verify`, "POST", {}),
                      "تحقق الخادم من سجل ملكية الموقع.",
                    )
                  }
                >
                  التحقق من TXT
                </Button>
                {s.status !== "REVOKED" && <>
                  <Button variant="secondary" disabled={busy} onClick={() => setSiteCommand({ id: s.id, action: "challenge" })}>تجديد تحدي TXT</Button>
                  <Button variant="danger-soft" disabled={busy} onClick={() => setSiteCommand({ id: s.id, action: "revoke" })}>إلغاء الموقع وروابطه</Button>
                  {siteCommand?.id === s.id && <div className="w-full space-y-2 rounded-lg border p-3">
                    <p>{siteCommand.action === "challenge" ? "سيصدر تحدي جديد ويلغى التحدي السابق. لا تمتد صلاحية إثبات الملكية حتى يتحقق الخادم من سجل TXT الجديد." : "سيُلغى الموقع وكل موصلاته ومفاتيحه. لا يمكن استئنافها؛ تُحفظ أدلة العقود والمحاسبة القائمة."}</p>
                    <Button variant={siteCommand.action === "revoke" ? "danger" : "primary"} disabled={busy} onClick={() => {
                      const action = siteCommand.action;
                      void run(async () => {
                        const result = await api(`/connect/sites/${s.id}/${action}`, "POST", { confirm: true });
                        setChallenge(action === "challenge" ? result.challenge : null); setSiteCommand(null);
                      }, action === "challenge" ? "صدر تحدي جديد؛ أضف TXT ثم تحقق منه." : "أُلغي الموقع وموصلاته ومفاتيحه مع حفظ الأدلة.");
                    }}>{siteCommand.action === "challenge" ? "تأكيد تجديد التحدي" : "تأكيد إلغاء الموقع وكل مفاتيحه"}</Button>
                    <Button variant="secondary" disabled={busy} onClick={() => setSiteCommand(null)}>تراجع</Button>
                  </div>}
                </>}
              </div>
            ))}
          </section>
          <nav aria-label="إدارة نشاطك من المحادثة" className="space-y-2 rounded-xl border p-4" data-testid="connect-in-chat">
            <p>كل ما يخص نشاطك يُدار من المحادثة:</p>
            <ul className="flex flex-wrap gap-3">
              {CHAT_CARDS.map(([label, ask]) => (
                <li key={ask}><Link href={`/ai?ask=${encodeURIComponent(ask)}`} className="inline-flex min-h-11 items-center font-semibold text-primary underline">{label}</Link></li>
              ))}
            </ul>
          </nav>
        </>
      )}
    </main>
  );
}
