import { useState } from "react";
import { Button } from "@/ui/Button";

/**
 * DINAR NEXT G2: one party's view of a buyer–seller thread, exactly as the server rebuilt it.
 * Each message shows who wrote it and how (their own words, or a DINAR draft they approved);
 * DINAR facts and system status are labelled separately. Display only: sending is always the
 * author's own confirmation in the conversation.
 */
export { normalizeInquiry, type InquiryPayload } from "./inquiry-types";
import type { InquiryPayload } from "./inquiry-types";

const DRAFT_STATUS: Record<string, string> = {
  PENDING: "بانتظار موافقتك — لم يُرسل بعد",
  CONFIRMED: "أُرسلت بعد موافقتك",
  CANCELLED: "أُلغيت؛ لم يُرسل شيء",
  EXPIRED: "انتهت صلاحيتها؛ لم يُرسل شيء",
  REJECTED: "لم تُرسل؛ لم يتغير شيء",
  EXECUTING: "قيد الإرسال",
};
const clock = (value: string | null) => (value ? new Date(value).toLocaleString("ar", { dateStyle: "short", timeStyle: "short" }) : "");

function Chip({ children, tone = "muted" }: { children: string; tone?: "muted" | "primary" }) {
  return <span className={`inline-flex max-w-full rounded-full px-2 py-0.5 text-[11px] leading-5 ${tone === "primary" ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}>{children}</span>;
}

export function InquirySurface({ inquiry, active, onSend }: { inquiry: InquiryPayload; active: boolean; onSend?: (text: string) => void }) {
  const send = active ? onSend : undefined;
  const [expanded, setExpanded] = useState(false);
  // Deal thread: a compact card in the conversation — the latest messages, the rest on request.
  const COMPACT = 3;
  const allMessages = inquiry.messages ?? [];
  const hidden = inquiry.deal && !expanded ? Math.max(0, allMessages.length - COMPACT) : 0;
  const shownMessages = hidden ? allMessages.slice(-COMPACT) : allMessages;
  const title = inquiry.view === "DRAFT" ? "مراجعة الرسالة قبل الإرسال" : inquiry.view === "LIST" ? "رسائل البيع والشراء" : inquiry.view === "INCOMING" ? "رسالة وصلتك عبر جاسم" : inquiry.view === "STATUS" ? "محادثة الاستفسار" : "استفسار";
  return (
    <section dir="rtl" aria-label={title} data-testid="inquiry-surface" data-view={inquiry.view} className="ai-surface mt-3 min-w-0 max-w-xl space-y-3 rounded-xl border border-border bg-card p-4 text-sm [overflow-wrap:anywhere]">
      <h3 className="flex flex-wrap items-center justify-between gap-2 font-semibold">
        <span>{title}</span>
        {inquiry.listing && <span className="min-w-0 truncate text-xs font-normal text-muted-foreground" dir="auto">{inquiry.listing.title}</span>}
      </h3>
      {inquiry.fact && (
        <p className="rounded-lg border border-border bg-background p-2 text-xs" data-testid="inquiry-fact">
          <Chip tone="primary">معلومة من سجل جاسم</Chip> <bdi>{inquiry.fact.text}</bdi>
        </p>
      )}
      {inquiry.notice && <p role="status">{inquiry.notice}</p>}
      {inquiry.view === "DRAFT" && (
        <div className="space-y-2" data-testid="inquiry-draft">
          <blockquote className="rounded-lg bg-muted/40 p-3 leading-7" dir="auto">{inquiry.body}</blockquote>
          {inquiry.provenanceLabel && <Chip>{inquiry.provenanceLabel}</Chip>}
          <ul className="list-inside list-disc text-xs text-muted-foreground">{inquiry.lines?.map((line, index) => <li key={index}>{line}</li>)}</ul>
          <p role="status" data-testid="inquiry-draft-status">{DRAFT_STATUS[inquiry.status ?? ""] ?? "راجع حالة الرسالة"}</p>
          {inquiry.status === "PENDING" && send && (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => send("أرسل")} data-testid="inquiry-send">أرسل</Button>
              <Button size="sm" variant="ghost" onClick={() => send("إلغاء")}>إلغاء</Button>
            </div>
          )}
        </div>
      )}
      {inquiry.messages && (
        <ol className="space-y-2" aria-label="الرسائل">
          {hidden > 0 && (
            <li><Button size="sm" variant="ghost" onClick={() => setExpanded(true)} data-testid="deal-show-all">عرض الرسائل السابقة ({hidden})</Button></li>
          )}
          {shownMessages.map((message) => (
            <li key={message.id} data-testid="inquiry-message" data-author={message.authorRole} data-provenance={message.provenance} className={`space-y-1 rounded-lg p-3 ${message.mine ? "bg-primary/5" : "border border-border bg-background"}`}>
              <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><b className="text-foreground">{message.authorLabel}</b><Chip>{message.provenanceLabel}</Chip><span>{clock(message.createdAt)}</span></p>
              <p className="leading-7" dir="auto">{message.body}</p>
              {message.photoUrl && (
                <a href={message.photoUrl} target="_blank" rel="noreferrer" className="block" data-testid="deal-photo">
                  <img src={message.photoUrl} alt={`صورة من ${message.authorLabel}`} loading="lazy" className="max-h-64 max-w-full rounded-lg border border-border object-contain" />
                </a>
              )}
              {message.photoUrl && <p className="text-[11px] text-muted-foreground">صورة فحصها جاسم قبل الإرسال وأزال بياناتها الوصفية.</p>}
              {message.mine && <p className="text-[11px] text-muted-foreground">{message.readAt ? "قرأها الطرف الآخر" : message.deliveredAt ? "وصلت إلى محادثته في جاسم ولم تُفتح بعد" : "أُرسلت"}</p>}
            </li>
          ))}
        </ol>
      )}
      {inquiry.deal && (
        <div className="space-y-2 rounded-lg border border-border bg-background p-3" data-testid="deal-thread" data-open={inquiry.deal.open ? "true" : "false"}>
          <p className="flex flex-wrap items-center gap-2 text-xs"><Chip tone="primary">محادثة الصفقة</Chip>{inquiry.deal.expiryLabel && <span className="text-muted-foreground" data-testid="deal-expiry">{inquiry.deal.expiryLabel}</span>}</p>
          {inquiry.deal.closedLabel && <p role="status" className="text-xs" data-testid="deal-closed" data-reason={inquiry.deal.closedReason ?? ""}>{inquiry.deal.closedLabel}</p>}
          {inquiry.deal.offer && <p className="text-xs" data-testid="deal-offer"><b>{inquiry.deal.offer.statusLabel}</b> <bdi>{inquiry.deal.offer.amountLabel}</bdi></p>}
          {inquiry.deal.agreement && (
            <div className="space-y-1 rounded-lg border border-primary/30 bg-primary/5 p-3 text-xs" data-testid="deal-agreement" data-status={inquiry.deal.agreement.status}>
              <p className="flex flex-wrap items-center gap-2"><Chip tone="primary">اتفاق بلا دفع</Chip><b>{inquiry.deal.agreement.statusLabel}</b></p>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                <dt className="text-muted-foreground">الكمية</dt><dd><bdi>{inquiry.deal.agreement.quantityLabel}</bdi></dd>
                <dt className="text-muted-foreground">سعر الوحدة</dt><dd><bdi>{inquiry.deal.agreement.unitLabel}</bdi> <span className="text-muted-foreground">({inquiry.deal.agreement.priceSourceLabel})</span></dd>
                <dt className="text-muted-foreground">الإجمالي</dt><dd><b><bdi>{inquiry.deal.agreement.totalLabel}</bdi></b></dd>
                <dt className="text-muted-foreground">التسليم</dt><dd>{inquiry.deal.agreement.handoverLabel}</dd>
                <dt className="text-muted-foreground">الدفع</dt><dd>{inquiry.deal.agreement.paymentLabel}</dd>
                <dt className="text-muted-foreground">كتبه</dt><dd>{inquiry.deal.agreement.proposerLabel}</dd>
              </dl>
              <p className="text-[11px] text-muted-foreground">{inquiry.deal.agreement.note}</p>
            </div>
          )}
          {inquiry.deal.commands && inquiry.deal.commands.length > 0 && send && (
            <div className="flex flex-wrap gap-2" data-testid="deal-commands">
              {inquiry.deal.commands.map((command) => (
                <Button key={command.text} size="sm" onClick={() => send(command.text)} data-testid="deal-command" data-kind={command.kind}>{command.text}</Button>
              ))}
            </div>
          )}
          {inquiry.deal.summary.length > 0 && (
            <div className="text-xs text-muted-foreground" data-testid="deal-summary">
              <p className="font-medium text-foreground">ملخص جاسم</p>
              <ul className="list-inside list-disc">{inquiry.deal.summary.map((line, index) => <li key={index} dir="auto">{line}</li>)}</ul>
            </div>
          )}
          {inquiry.deal.suggestions.length > 0 && send && (
            <div className="flex flex-wrap gap-2" aria-label="اقتراحات جاسم" data-testid="deal-suggestions">
              {inquiry.deal.suggestions.map((suggestion) => (
                <Button key={suggestion.text} size="sm" variant="ghost" onClick={() => send(suggestion.text)} data-testid="deal-suggestion">{suggestion.text}</Button>
              ))}
            </div>
          )}
          {inquiry.deal.suggestions.length > 0 && send && <p className="text-[11px] text-muted-foreground">اقتراحات جاسم لا تُرسل إلا بعد أن تراجعها وتوافق عليها.</p>}
          {inquiry.deal.photo?.hint && send && <p className="text-[11px] text-muted-foreground" data-testid="deal-photo-hint">{inquiry.deal.photo.hint}</p>}
          <p className="text-[11px] text-muted-foreground">{inquiry.deal.privacyNote}</p>
        </div>
      )}
      {inquiry.view === "NOTICE" && inquiry.suggestions && inquiry.suggestions.length > 0 && send && (
        <div className="flex flex-wrap gap-2" data-testid="inquiry-notice-suggestions">
          {inquiry.suggestions.map((suggestion) => <Button key={suggestion.text} size="sm" onClick={() => send(suggestion.text)}>{suggestion.text}</Button>)}
        </div>
      )}
      {inquiry.statusLabel && <p role="status" className="text-xs" data-testid="inquiry-status">{inquiry.statusLabel}</p>}
      {inquiry.view === "INCOMING" && inquiry.awaitingMe && send && <p className="text-xs text-muted-foreground">اكتب ردك في المحادثة، وسأعرضه عليك قبل إرساله كما هو.</p>}
      {inquiry.responseTime && <p className="text-xs text-muted-foreground" data-testid="deal-response-time">{inquiry.responseTime}</p>}
      {inquiry.items && (
        <ul className="space-y-2" aria-label="المحادثات">
          {inquiry.items.map((item) => (
            <li key={item.inquiryId} className="rounded-lg border border-border p-3" data-testid="inquiry-item">
              <p className="flex flex-wrap justify-between gap-2"><span className="font-medium" dir="auto">{item.listingTitle}</span><Chip tone={item.awaitingMe ? "primary" : "muted"}>{item.awaitingMe ? "بانتظار ردك" : item.statusLabel}</Chip></p>
              {item.lastMessage && <p className="mt-1 truncate text-xs text-muted-foreground" dir="auto">{item.lastMessage.authorLabel}: {item.lastMessage.body}</p>}
              {item.deal && (
                <p className="mt-1 flex flex-wrap gap-2 text-[11px] text-muted-foreground" data-testid="inquiry-item-deal">
                  {item.deal.open && item.deal.daysLeft !== null && <span>تُغلق بعد {item.deal.daysLeft} يوم بلا رسائل</span>}
                  {item.deal.agreementLabel && <Chip tone="primary">{`الاتفاق: ${item.deal.agreementLabel}`}</Chip>}
                  {!item.deal.open && item.deal.closedLabel && <span>{item.deal.closedLabel}</span>}
                </p>
              )}
            </li>
          ))}
          {!inquiry.items.length && <li role="status">لا توجد رسائل بعد.</li>}
        </ul>
      )}
      {inquiry.notification && <p className="text-xs text-muted-foreground" data-testid="inquiry-notification">{inquiry.notification.label}</p>}
      {inquiry.privacyNote && <p className="text-xs text-muted-foreground">{inquiry.privacyNote}</p>}
    </section>
  );
}
