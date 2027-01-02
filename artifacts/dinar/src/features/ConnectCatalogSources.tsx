import { useEffect, useState } from "react";
import { api } from "@/account/Account";
import { Button } from "@/ui/Button";
import { CONNECT_MCP_CATALOG_TOOL, CONNECT_MCP_CATALOG_INPUT_SHA256, ConnectCatalogReceiptSchema } from "@workspace/api-zod/connect-platform";
import { ConnectOAuthControls } from "./ConnectOAuthControls";
import type { ConnectOwnPartner, ConnectRun } from "./connect-own-partner";

const field =
  "min-h-11 w-full rounded-lg border bg-background px-3 py-2 text-foreground focus-visible:outline-2 focus-visible:outline-offset-2";

/** Where the store's catalog is read from: each source is reviewed before it reads anything. */
export function ConnectCatalogSources({ partner, busy, run }: { partner: ConnectOwnPartner; busy: boolean; run: ConnectRun }) {
  const [integrationKind, setIntegrationKind] = useState<"API" | "FEED" | "OAUTH" | "MCP" | "WEBSITE">("API"), [endpoint, setEndpoint] = useState("");
  const [websiteCategoryId, setWebsiteCategoryId] = useState(""), [categories, setCategories] = useState<{ id: string; label: string }[]>([]);
  const [mcpOAuth, setMcpOAuth] = useState(false);
  const [oauthClientId, setOAuthClientId] = useState(""), [oauthAuthorize, setOAuthAuthorize] = useState(""), [oauthToken, setOAuthToken] = useState("");
  const [syncReview, setSyncReview] = useState<string | null>(null), [issued, setIssued] = useState("");
  const [siteId, setSiteId] = useState(""), [name, setName] = useState(""), [prefix, setPrefix] = useState("/products/");
  const useOAuth = integrationKind === "OAUTH" || (integrationKind === "MCP" && mcpOAuth);
  useEffect(() => { void api("/categories").then(setCategories).catch(() => undefined); }, []);
  return (
    <section className="space-y-3 rounded-2xl border border-border/85 bg-card/95 p-4 shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_12px_28px_-14px_rgba(0,0,0,0.18)] md:p-5">
      <h2 className="font-bold">ربط كتالوج خارجي</h2>
      <p>
        هذا المسار يتيح إرسال كتالوج عبر API بعد مراجعة الهوية والموقع
        والصلاحيات. النمط محاكاة فقط. لا يشغّل شراءً أو خدمة مدفوعة.
      </p>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          void run(
            () =>
              api(
                `/connect/partners/${partner.id}/integrations`,
                "POST",
                {
                  siteId,
                  kind: integrationKind,
                  ...(integrationKind === "WEBSITE" ? { websiteCategoryId } : {}),
                  ...(integrationKind === "MCP" ? { reviewedTools: [{ name: CONNECT_MCP_CATALOG_TOOL, inputSchemaSha256: CONNECT_MCP_CATALOG_INPUT_SHA256, readOnly: true, capability: "CATALOG_READ" }] } : {}),
                  ...(useOAuth ? { oauth: { clientId: oauthClientId, authorizationEndpoint: oauthAuthorize, tokenEndpoint: oauthToken, scopes: ["catalog.read"] } } : {}),
                  ...(endpoint.trim() ? { endpointUrl: endpoint.trim() } : {}),
                  name,
                  capabilities: [
                    "CATALOG_READ",
                    "CATALOG_IMPORT",
                    "EXTERNAL_REFERRAL",
                  ],
                  mode: "SIMULATION_ONLY",
                  allowedPathPrefixes: [prefix],
                },
              ),
            "حُفظ الربط للمراجعة؛ لم يُفعّل تلقائيًا.",
          );
        }}
      >
        <label className="block">
          الموقع
          <select
            required
            value={siteId}
            onChange={(e) => setSiteId(e.target.value)}
            className={field}
          >
            <option value="">اختر موقعًا موثّقًا</option>
            {partner.sites
              .filter((s) => s.status === "VERIFIED")
              .map((s) => (
                <option key={s.id} value={s.id}>
                  {s.hostname}
                </option>
              ))}
          </select>
        </label>
        <label className="block">نوع المصدر<select className={field} value={integrationKind} onChange={e => setIntegrationKind(e.target.value as "API" | "FEED" | "OAUTH" | "MCP" | "WEBSITE")}><option value="API">API — إرسال أو قراءة JSON</option><option value="FEED">{partner.priceFile ? "ملف أسعار Excel أو CSV، أو تغذية JSON" : "تغذية JSON للقراءة"}</option><option value="OAUTH">حساب OAuth عام للقراءة — PKCE</option><option value="MCP">MCP — لقطة كتالوج مراجعة للقراءة</option><option value="WEBSITE">صفحة موقع — بيانات منتجات وخدمات منظمة</option></select></label>
        <label className="block">{integrationKind === "WEBSITE" ? "عنوان صفحة HTML للفحص" : integrationKind === "MCP" ? "عنوان خادم MCP للقراءة" : integrationKind === "FEED" && partner.priceFile ? "رابط ملف الأسعار على موقعك" : "عنوان JSON للقراءة (اختياري عند إرسال API)"}<input className={field} type="url" dir="ltr" value={endpoint} required={integrationKind !== "API"} maxLength={500} placeholder="https://shop.example.com/catalog.json" onChange={e => setEndpoint(e.target.value)} /></label>
        {integrationKind === "FEED" && partner.priceFile && <p className="text-sm text-muted-foreground">ضع رابط الملف الذي يصدّره برنامجك (.xlsx أو .csv). يحدّث جاسم منه سعر وكمية منتجاتك المنشورة هنا بحسب الباركود أو رمز الصنف، ولا ينشر منتجًا جديدًا.</p>}
        {integrationKind === "WEBSITE" && <fieldset className="space-y-3 rounded-lg border p-3"><legend>فهرسة صفحة مصرح بها</legend><p>يقرأ جاسم صفحة واحدة من موقعك وبيانات Product/Service المنظمة فقط؛ لا ينفذ JavaScript ولا يتبع الروابط. اختر التصنيف صراحةً. تخفى عناصر هذا المصدر التي لا يعود الفحص يثبتها، مع حفظ تاريخها.</p><label className="block">تصنيف عناصر الصفحة<select className={field} required value={websiteCategoryId} onChange={e => setWebsiteCategoryId(e.target.value)}><option value="">اختر تصنيفًا للمراجعة</option>{categories.map(category => <option key={category.id} value={category.id}>{category.label}</option>)}</select></label></fieldset>}
        {integrationKind === "MCP" && <fieldset className="space-y-2 rounded-lg border p-3"><legend>كتالوج MCP للقراءة فقط</legend><p>يلزم دعم العملية catalog.read_snapshot دون مدخلات، مع بيانات كتالوج منظمة ومراجعة مستقلة. لا يستورد جاسم تعليمات المزوّد أو أدوات الشراء والدفع.</p><label className="flex min-h-11 items-center gap-2"><input type="checkbox" checked={mcpOAuth} onChange={e => setMcpOAuth(e.target.checked)} />هذا المصدر يتطلب تفويض حساب قراءة عبر OAuth</label></fieldset>}
        {useOAuth && <fieldset className="space-y-3 rounded-lg border p-3"><legend>إعدادات عميل عام للقراءة فقط</legend><p>يلزم أن تدعم الشركة نطاق catalog.read وPKCE. هذه المرحلة لا تدعم أسرار العملاء أو صلاحيات الدفع. يجب تسجيل رابط عودة جاسم المعتمد لدى المزوّد.</p><label className="block">معرّف العميل العام<input className={field} required maxLength={200} dir="ltr" value={oauthClientId} onChange={e => setOAuthClientId(e.target.value)} /></label><label className="block">عنوان التفويض HTTPS<input className={field} type="url" required dir="ltr" value={oauthAuthorize} onChange={e => setOAuthAuthorize(e.target.value)} /></label><label className="block">عنوان تبادل رمز القراءة HTTPS<input className={field} type="url" required dir="ltr" value={oauthToken} onChange={e => setOAuthToken(e.target.value)} /></label></fieldset>}
        <label className="block">
          اسم الربط
          <input
            required
            minLength={2}
            maxLength={100}
            className={field}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        <label className="block">
          بادئة مسارات عروض الموقع
          <input
            required
            dir="ltr"
            className={field}
            value={prefix}
            onChange={(e) => setPrefix(e.target.value)}
          />
        </label>
        <Button disabled={busy} type="submit">
          مراجعة الربط وحفظه
        </Button>
      </form>
      {partner.integrations.map((i) => (
        <div key={i.id} className="space-y-2 rounded-lg border p-3">
          <h3>
            {i.name} — {i.status}
          </h3>
          <p className="break-words">{i.capabilities.join("، ")}</p>
          {(i.kind === "OAUTH" || Boolean(i.config?.oauth)) && i.status === "APPROVED" && i.endpointUrl && <ConnectOAuthControls integrationId={i.id} revision={i.revision} endpoint={i.endpointUrl} />}
          <div className="flex flex-wrap gap-2">
            {i.status === "APPROVED" && (
              <>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const r = await api(
                        `/connect/integrations/${i.id}/credentials`,
                        "POST",
                        {},
                      );
                      setIssued(r.key);
                    }, "أُصدر مفتاح جديد وأُلغي السابق. احفظه الآن؛ لن يُعرض مجددًا.")
                  }
                >
                  إصدار / تدوير المفتاح
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () =>
                        api(
                          `/connect/integrations/${i.id}/suspend`,
                          "POST",
                          {},
                        ),
                      "عُلّق الربط وتوقفت عروضه وروابطه، وأُلغيت مفاتيحه. عند الاستئناف ستعيد ربط الحساب.",
                    )
                  }
                >
                  تعليق الربط
                </Button>
              </>
            )}
            {i.status === "APPROVED" && ["FEED", "API", "OAUTH", "MCP", "WEBSITE"].includes(i.kind) && i.endpointUrl && <>
              <Button variant="secondary" disabled={busy} aria-label={`مزامنة كتالوج ${i.name}`} onClick={() => setSyncReview(i.id)}>مراجعة مزامنة الكتالوج</Button>
              {syncReview === i.id && <div className="w-full space-y-2 rounded-lg border p-3"><p>سيقرأ جاسم المصدر المعتمد ويحدّث الكتالوج بعد فحص الصلاحيات والبيانات. فهرسة الموقع تفحص صفحة واحدة وتخفي عناصر المصدر الغائبة دون محو تاريخها. لا ينفذ شراءً ولا يتبع روابط أخرى.</p><Button disabled={busy} onClick={() => void run(async () => {
                const receipt = ConnectCatalogReceiptSchema.parse(await api(`/connect/integrations/${i.id}/sync`, "POST", { confirm: true, expectedRevision: i.revision })); setSyncReview(null); return receipt;
              }, receipt => receipt.websiteStatus === "NO_VERIFIABLE_DATA" ? "لم يعثر هذا الفحص على بيانات قابلة للتحقق؛ أُخفي العرض السابق لهذا المصدر مع حفظ تاريخه." : receipt.prices ? `قرأت الأسعار من نظامك. عُدّل ${receipt.prices.updated}، وبقي كما هو ${receipt.prices.unchanged}، وينتظر مراجعتك ${receipt.prices.held}، وليس بين منتجاتك ${receipt.prices.unknown}.` : "اكتملت مزامنة الدفعة من المصدر المعتمد.")}>تأكيد قراءة الكتالوج ومزامنته</Button><Button variant="secondary" disabled={busy} onClick={() => setSyncReview(null)}>تراجع عن المزامنة</Button></div>}
            </>}
            {i.status === "SUSPENDED" && (
              <Button
                disabled={busy}
                onClick={() =>
                  void run(
                    () =>
                      api(
                        `/connect/integrations/${i.id}/resume`,
                        "POST",
                        {},
                      ),
                    (resumed: { reconnectRequired?: boolean }) => resumed.reconnectRequired
                      ? "استؤنف الربط، لكن التعليق ألغى مفاتيح متجرك حمايةً لك. أعد ربط الحساب أو أدخل المفتاح ليعمل."
                      : "استؤنف الربط بعد فحص الاعتماد الحالي.",
                  )
                }
              >
                استئناف
              </Button>
            )}
            {i.status !== "REVOKED" && (
              <Button
                variant="danger"
                disabled={busy}
                onClick={() =>
                  void run(
                    () =>
                      api(
                        `/connect/integrations/${i.id}/revoke`,
                        "POST",
                        {},
                      ),
                    "أُلغي الربط ومفاتيحه.",
                  )
                }
              >
                إلغاء الربط ومفاتيحه
              </Button>
            )}
          </div>
        </div>
      ))}
      {issued && (
        <div className="break-all rounded-lg border p-3">
          <p>مفتاح سري يظهر مرة واحدة. لا تشاركه في المحادثة.</p>
          <code dir="ltr">{issued}</code>
          <Button variant="secondary" onClick={() => setIssued("")}>
            إخفاء المفتاح
          </Button>
        </div>
      )}
    </section>
  );
}
