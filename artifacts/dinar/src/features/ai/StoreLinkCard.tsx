import { useState } from "react";
import { StoreCodeSteps, setupLink } from "./store-code-steps";
import { Check, Copy, Link2, ShieldCheck, Share2 } from "lucide-react";

/**
 * «اربط متجري» card (Jassim Connect, DINAR_CONNECT_STORE_LINK): the server-issued Meta Tag code with
 * a copy button, and the DNS TXT record behind «أضف سجل DNS بدلًا منه». The «تحقق» button is the
 * card's options row (the same words a user could type); nothing here proves ownership by itself.
 */
type PreviewPrice = { amountMinor: number; currency: string; minorUnitScale: number } | null;
/** The public-page snapshot read at «اربط متجري» (DINAR_CONNECT_PUBLIC_PREVIEW). */
export type StorePreview =
  | { status: "PENDING_REVIEW" | "LISTED" | "REJECTED" | "HIDDEN"; itemCount: number; items: { title: string; price: PreviewPrice }[]; observedAt: string }
  | { status: "UNREADABLE"; reason: string };
export type StoreLink = {
  view: "CODE" | "NOT_YET" | "VERIFIED" | "PREVIEW_ONLY";
  preview?: StorePreview;
  hostname: string;
  platformLabel?: string;
  platform?: string;
  /** DINAR_CONNECT_EASY_LINK: steps for this platform and the link for the developer. */
  easy?: boolean;
  oauth?: { label: string; available: boolean } | null;
  metaTag?: string;
  dns?: { recordName: string; value: string };
  challengeExpiresAt?: string;
  validUntil?: string | null;
};

export function isStoreLink(value: unknown): value is StoreLink {
  const card = value as StoreLink | undefined;
  return Boolean(card && typeof card === "object" && typeof card.hostname === "string" && ["CODE", "NOT_YET", "VERIFIED", "PREVIEW_ONLY"].includes(card.view));
}

const dayLabel = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString("ar-u-nu-latn", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" }) : "";

export const previewPrice = (price: PreviewPrice) =>
  price ? `${(price.amountMinor / 10 ** price.minorUnitScale).toLocaleString("ar-u-nu-latn", { maximumFractionDigits: price.minorUnitScale })} ${price.currency}` : "السعر على الموقع";

const PREVIEW_STATUS: Record<string, string> = {
  PENDING_REVIEW: "تراها أنت الآن فقط؛ تظهر للمشترين بعد نظرة سريعة من جاسم، بلا مستندات.",
  LISTED: "ظاهرة للمشترين كمتجر غير موثّق؛ زر الشراء يفتح موقعك.",
  REJECTED: "لم تُقبل للعرض على المشترين.",
  HIDDEN: "مخفية عن المشترين بقرار من جاسم.",
};

function PreviewBlock({ preview }: { preview: StorePreview }) {
  if (preview.status === "UNREADABLE") return <p className="mt-2 text-xs text-muted-foreground" data-testid="store-preview-unreadable">{preview.reason}</p>;
  return (
    <div className="mt-2 rounded-lg border border-border p-2" data-testid="store-preview" data-status={preview.status}>
      <p className="text-xs font-semibold">
        منتجاتك من صفحة متجرك ({preview.itemCount.toLocaleString("ar-u-nu-latn")}) <span className="font-normal text-muted-foreground">— غير موثّق</span>
      </p>
      <ul className="mt-1 space-y-0.5 text-xs">
        {preview.items.map((item, index) => (
          <li key={index} className="flex justify-between gap-2"><span className="truncate">{item.title}</span><span className="shrink-0 text-muted-foreground">{previewPrice(item.price)}</span></li>
        ))}
      </ul>
      <p className="mt-1 text-xs text-muted-foreground">{PREVIEW_STATUS[preview.status]}</p>
    </div>
  );
}

export function CopyValue({ value, label, testId }: { value: string; label: string; testId: string }) {
  const [state, setState] = useState<"IDLE" | "DONE" | "FAILED">("IDLE");
  return (
    <div className="mt-2">
      <code dir="ltr" className="block select-all break-all rounded-lg bg-muted px-2 py-1.5 text-xs" data-testid={testId}>{value}</code>
      <button
        type="button"
        className="mt-1 inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1 text-xs"
        aria-label={`نسخ ${label}`}
        onClick={async () => {
          try {
            if (!navigator.clipboard?.writeText) throw new Error("clipboard unavailable");
            await navigator.clipboard.writeText(value);
            setState("DONE");
          } catch {
            setState("FAILED");
          }
        }}
      >
        {state === "DONE" ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
        {state === "DONE" ? "تم النسخ" : "نسخ الرمز"}
      </button>
      {state === "FAILED" && <p role="status" className="mt-1 text-xs text-muted-foreground">تعذر النسخ. حدّد الرمز وانسخه يدويًا.</p>}
    </div>
  );
}

/** «أرسلها لمطوّري»: the code and its steps in one link, for whoever built the site. */
function SendToDeveloper({ card }: { card: StoreLink }) {
  const [state, setState] = useState<"IDLE" | "DONE" | "FAILED">("IDLE");
  const link = setupLink(card);
  if (!link) return null;
  return (
    <div className="mt-3">
      <button type="button" className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border px-3 py-2 font-medium" data-testid="store-link-developer"
        onClick={async () => {
          try {
            if (navigator.share) await navigator.share({ title: `رمز ربط ${card.hostname} بجاسم`, url: link });
            else { await navigator.clipboard.writeText(link); setState("DONE"); }
          } catch (error) { if ((error as Error).name !== "AbortError") setState("FAILED"); }
        }}>
        {state === "DONE" ? <Check size={16} aria-hidden /> : <Share2 size={16} aria-hidden />}{state === "DONE" ? "تم نسخ الرابط، أرسله الآن" : "أرسلها لمطوّري"}
      </button>
      {state === "FAILED" && <p role="status" className="mt-1 break-all text-xs"><span>انسخ هذا الرابط وأرسله: </span><bdi dir="ltr">{link}</bdi></p>}
    </div>
  );
}

export function StoreLinkCard({ card }: { card: StoreLink }) {
  const [showDns, setShowDns] = useState(false);
  return (
    <section className="ai-surface mt-3 max-w-xl rounded-xl border border-border bg-card p-3 text-sm" aria-label="ربط المتجر بجاسم" data-testid="store-link" data-view={card.view}>
      <p className="inline-flex items-center gap-1.5 font-semibold">
        {card.view === "VERIFIED" ? <ShieldCheck size={14} aria-hidden /> : <Link2 size={14} aria-hidden />}
        <span dir="ltr">{card.hostname}</span>
        {card.platformLabel && <span className="text-xs font-normal text-muted-foreground">— {card.platformLabel}</span>}
      </p>
      {card.preview && <PreviewBlock preview={card.preview} />}
      {card.view === "PREVIEW_ONLY" && (
        <p className="mt-2 text-xs text-muted-foreground">الطلب داخل جاسم والدفع عند الاستلام وCliQ يُفتح بعد توثيق ملكية موقعك.</p>
      )}
      {card.view === "VERIFIED" && (
        <p className="mt-1 text-xs text-muted-foreground" data-testid="store-link-verified">
          الملكية موثّقة{card.validUntil ? ` حتى ${dayLabel(card.validUntil)}` : ""}.
        </p>
      )}
      {card.easy && card.view === "CODE" && card.metaTag && (
        <>
          <p className="mt-3 font-medium">1. انسخ الرمز</p>
          <CopyValue value={card.metaTag} label="رمز التحقق" testId="store-link-meta" />
          <p className="mt-3 font-medium">2. ضعه في متجرك</p>
          <StoreCodeSteps platform={card.platform} />
          <p className="mt-3 font-medium">3. احفظ وانشر، ثم اضغط «تحقق» هنا</p>
          <SendToDeveloper card={card} />
        </>
      )}
      {!card.easy && card.view === "CODE" && card.metaTag && (
        <>
          <p className="mt-2 font-medium">تأكيد ملكية موقعك: رمز Meta Tag (الأسهل)</p>
          <p className="mt-1">١. انسخ رمز التحقق الخاص بموقعك:</p>
          <CopyValue value={card.metaTag} label="رمز التحقق" testId="store-link-meta" />
          <p className="mt-2">٢. أضفه في إعدادات موقعك: Header Code أو Custom HTML أو إعدادات SEO.</p>
          <p className="mt-1">٣. اضغط «تحقق».</p>
        </>
      )}
      {!card.easy && card.view === "NOT_YET" && <p className="mt-1 text-xs text-muted-foreground">لم يكتمل التحقق بعد؛ يمكنك المحاولة مرة أخرى.</p>}
      {card.view === "CODE" && card.dns && (
        <div className="mt-2">
          <button type="button" className="text-xs underline" aria-expanded={showDns} onClick={() => setShowDns((open) => !open)} data-testid="store-link-dns-toggle">
            أضف سجل DNS بدلًا منه
          </button>
          {showDns && (
            <div className="mt-1 text-xs" data-testid="store-link-dns">
              <p>النوع: TXT — الاسم: <span dir="ltr">{card.dns.recordName}</span></p>
              <CopyValue value={card.dns.value} label="قيمة سجل DNS" testId="store-link-dns-value" />
            </div>
          )}
        </div>
      )}
      {(card.view === "CODE" || card.view === "NOT_YET") && card.challengeExpiresAt && (
        <p className="mt-2 text-xs text-muted-foreground">الرمز صالح حتى {dayLabel(card.challengeExpiresAt)}.</p>
      )}
    </section>
  );
}
