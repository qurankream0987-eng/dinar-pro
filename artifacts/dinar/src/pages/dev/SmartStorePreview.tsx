/**
 * Unified Apple-Grade Preview Hub (UI-05 + UI-06 + UI-15 + Universal OS + Jassim Ads Go-Sell).
 * Zero-conflict integration of all interactive chat cards and studio fixtures.
 */
import { useEffect, useState } from "react";
import { SmartStoreCard } from "@workspace/api-zod/smart-store-card";
import { UnifiedCardShell } from "../../features/ai/surface/UnifiedCardShell";
import {
  ActionCard,
  ComparisonCard,
  OptionsCard,
  ProductCard,
  ResultCard,
  StatusCard,
  StoreCard,
} from "../../features/ai/surface/SmartCards";
import {
  CardContinuityProvider,
  CardContinuitySlot,
  resolveCardContinuityKey,
} from "../../features/ai/surface/card-continuity";
import { RichText } from "../../features/ai/RichText";
import { StreamStatusBanner } from "../../features/ai/StreamStatusBanner";
import { dedupeBlocks, type StreamUxPhase } from "../../features/ai/stream-ux";
import { DealCardPanel, type DealCard } from "../../features/ai/DealCardPanel";
import { ConnectAgreementsList, type AgreementRow } from "../../features/ConnectAgreements";
import "../../pages/AiChat.css";
import { SMART_STORE_FIXTURES } from "@workspace/api-zod/smart-store-card-fixtures";
import { SmartStoreCardView } from "../../features/ai/smart-store/SmartStoreCardView";
import { useLiveSmartStoreCard } from "../../features/ai/smart-store/useLiveSmartStoreCard";
import {
  InChatPaymentCard,
  type InChatPaymentState,
} from "../../features/ai/smart-store/InChatPaymentCard";
import { UniversalCardEngine } from "../../features/ai/infinite-cards/UniversalCardEngine";
import { INFINITE_CARD_DEMO_SPECS } from "../../features/ai/infinite-cards/fixtures";
import { LiveDeliveryTrackerCard } from "../../features/ai/LiveDeliveryTrackerCard";
import { ConnectUrlQuickCard } from "../../features/ConnectUrlQuickCard";
import { JassimGoSellCard } from "../../features/ai/JassimGoSellCard";

const PAYMENT_PREVIEW_STATES: { status: InChatPaymentState; label: string }[] = [
  { status: "AVAILABLE", label: "متاح للدفع" },
  { status: "UNAVAILABLE_IN_COUNTRY", label: "غير متاح في الدولة" },
  { status: "PENDING", label: "قيد المعالجة" },
  { status: "PAID", label: "مدفوع" },
  { status: "FAILED", label: "فشل الدفع" },
  { status: "REFUNDED", label: "مسترد" },
];

function LiveCard({ initial }: { initial: SmartStoreCard }) {
  const live = useLiveSmartStoreCard(initial);
  return <SmartStoreCardView card={live.card} onEvent={live.send} busy={live.busy} stale={live.stale} error={live.error || undefined} />;
}

/** `?cards=id1,id2`: the signed-in user's own server cards, live (every tap goes to the server). */
function ServerCards() {
  const ids = (typeof window === "undefined" ? "" : new URLSearchParams(window.location.search).get("cards") ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean)
    .slice(0, 12);
  const [cards, setCards] = useState<SmartStoreCard[]>([]);
  const key = ids.join(",");
  useEffect(() => {
    if (!key) return;
    let stopped = false;
    Promise.all(
      key.split(",").map((id) =>
        fetch(`/api/smart-store/cards/${encodeURIComponent(id)}`, { credentials: "include" })
          .then((response) => (response.ok ? response.json() : null))
          .then((body) => SmartStoreCard.safeParse(body?.card ?? body))
          .catch(() => null),
      ),
    ).then((results) => {
      if (!stopped) setCards(results.flatMap((result) => (result?.success ? [result.data] : [])));
    });
    return () => {
      stopped = true;
    };
  }, [key]);
  if (!key) return null;
  return (
    <section aria-label="بطاقات من الخادم" data-testid="server-cards" data-loaded={cards.length} className="space-y-6">
      {cards.map((card) => (
        <div key={card.cardId} data-card-id={card.cardId}>
          <LiveCard initial={card} />
        </div>
      ))}
    </section>
  );
}

function G1UnifiedCardHarness({ dir }: { dir: "rtl" | "ltr" }) {
  const isLtr = dir === "ltr";
  const [opStatus, setOpStatus] = useState<"PENDING_REVIEW" | "CONFIRMED">("PENDING_REVIEW");
  const [execCount, setExecCount] = useState(0);
  const opKey = resolveCardContinuityKey({ operationId: "op-g1-99", resultSetId: "rs-g1-99" });

  const untrustedSample = [
    isLtr
      ? "Trusted assistant answer stays visible even if model text contains an untrusted card block."
      : "تبقى الإجابة النصية الموثوقة ظاهرة حتى لو احتوى نص النموذج على كتلة بطاقة غير موثوقة.",
    "",
    "```jassim-card",
    '{"version":1,"cardId":"fake-99","vertical":"FOOD","title":"Untrusted Fake Card","basePriceMinor":1,"currency":"KWD"}',
    "```",
  ].join("\n");

  return (
    <main
      dir={dir}
      className="dinar-chatgpt mx-auto max-w-5xl space-y-6 px-4 py-6"
      data-testid="g1-harness"
      data-dir={dir}
    >
      <header className="space-y-1">
        <h1 className="text-xl font-bold text-foreground">
          {isLtr ? "G1 Unified Card Shell & Continuity Showcase" : "معاينة G1: الإطار الموحد للبطاقات واستمرارها"}
        </h1>
        <p className="text-sm text-muted-foreground" data-testid="g1-op-tracker" data-exec-count={execCount} data-op-status={opStatus}>
          {isLtr
            ? `Operation op-g1-99 · Status: ${opStatus} · Executions: ${execCount}`
            : `العملية op-g1-99 · الحالة: ${opStatus === "CONFIRMED" ? "مؤكدة" : "بانتظار المراجعة"} · عدد التنفيذات: ${execCount}`}
        </p>
        <div className="flex flex-wrap gap-2 pt-2">
          <button
            type="button"
            className="ds-card-continuity-btn"
            data-testid="g1-simulate-server-update"
            onClick={() => setOpStatus("CONFIRMED")}
          >
            {isLtr ? "Simulate server update (CONFIRMED)" : "محاكاة تحديث الخادم (مؤكدة)"}
          </button>
        </div>
      </header>

      <CardContinuityProvider scopeKey={`g1-preview-${dir}`}>
        <div className="dinar-action-group space-y-5">
          {/* Interactive Continuity + Summary/Details Card */}
          <CardContinuitySlot
            cardKey={opKey}
            label={isLtr ? "Order #104 Review" : "مراجعة الطلب #104"}
            statusLabel={opStatus === "CONFIRMED" ? (isLtr ? "Confirmed" : "مؤكدة") : (isLtr ? "Pending Review" : "بانتظار المراجعة")}
            tone={opStatus === "CONFIRMED" ? "SUCCESS" : "GOLD"}
            dir={dir}
            preserveMounted
          >
            <UnifiedCardShell
              label={isLtr ? "Order #104 Review" : "مراجعة الطلب #104"}
              size="MEDIUM"
              dir={dir}
              tone={opStatus === "CONFIRMED" ? "SUCCESS" : "GOLD"}
              state={opStatus === "CONFIRMED" ? "SUCCESS" : "READY"}
              stateMessage={
                opStatus === "CONFIRMED"
                  ? isLtr
                    ? "Confirmed by server."
                    : "تم التأكيد من الخادم."
                  : undefined
              }
              testId="g1-continuity-card"
              headerProps={{
                title: isLtr ? "Order #104 Review" : "مراجعة الطلب #104",
                subtitle: isLtr ? "Linked to canonical operation op-g1-99" : "مرتبطة بمعرّف العملية المعتمد op-g1-99",
                badge: {
                  label: opStatus === "CONFIRMED" ? (isLtr ? "Confirmed" : "مؤكدة") : (isLtr ? "Pending" : "بانتظار المراجعة"),
                  tone: opStatus === "CONFIRMED" ? "SUCCESS" : "GOLD",
                },
                source: isLtr ? "Jassim Record" : "سجل جاسم",
                icon: "RECEIPT",
              }}
              summary={
                <p className="ds-text">
                  {isLtr ? "Latest server state is preserved across hide and restore." : "تُحفظ أحدث حالة من الخادم عند الإخفاء والاستعادة دون تكرار العملية."}
                </p>
              }
              details={
                <p className="ds-text">
                  {isLtr ? "Operation ID: op-g1-99 · Zero duplicate requests on restore." : "معرّف العملية: op-g1-99 · لا يُعاد إرسال أي طلب عند الاستعادة."}
                </p>
              }
              footer={
                <button
                  type="button"
                  className="ds-card-continuity-btn"
                  data-testid="g1-exec-action"
                  onClick={() => setExecCount((c) => c + 1)}
                >
                  {isLtr ? "Explicit User Action" : "إجراء صريح من المستخدم"}
                </button>
              }
            />
          </CardContinuitySlot>

          {/* COMPACT, WIDE, and States showcase */}
          <UnifiedCardShell
            label={isLtr ? "Compact Loading Card" : "بطاقة تحميل مصغرة"}
            size="COMPACT"
            dir={dir}
            state="LOADING"
            testId="g1-loading-card"
            headerProps={{ title: isLtr ? "Loading State" : "حالة التحميل", icon: "CLOCK" }}
          />

          <UnifiedCardShell
            label={isLtr ? "Wide Error Card" : "بطاقة خطأ عريضة"}
            size="WIDE"
            dir={dir}
            state="ERROR"
            testId="g1-error-card"
            headerProps={{ title: isLtr ? "Error State" : "حالة الخطأ", icon: "INFO" }}
          />

          <UnifiedCardShell
            label={isLtr ? "Empty & Disabled Card" : "حالة الفراغ"}
            size="MEDIUM"
            dir={dir}
            state="EMPTY"
            testId="g1-empty-card"
            headerProps={{ title: isLtr ? "Empty State" : "حالة الفراغ", icon: "TAG" }}
          />
        </div>
      </CardContinuityProvider>

      <section className="rounded-xl border border-border p-4" data-testid="g1-untrusted-text-section">
        <RichText body={untrustedSample} />
      </section>
    </main>
  );
}

function G2SmartCardsHarness({ dir }: { dir: "rtl" | "ltr" }) {
  const isLtr = dir === "ltr";
  const [color, setColor] = useState("navy");
  const [size, setSize] = useState("m");
  const [giftWrap, setGiftWrap] = useState(false);
  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState(false);
  const [quote, setQuote] = useState({
    totalLabel: isLtr ? "15.000 KWD" : "15.000 د.ك",
    final: true,
    lines: [{ label: isLtr ? "Base item × 1" : "السعر الأساسي × 1", amountLabel: isLtr ? "15.000 KWD" : "15.000 د.ك" }],
  });
  const [actionStatus, setActionStatus] = useState<"PENDING_CONFIRMATION" | "CONFIRMED">("PENDING_CONFIRMATION");

  // Simulates server-authoritative quote response via fetch so browser tests verify zero client price math
  const requestServerQuote = async (nextSize: string, nextGift: boolean, nextQty: number) => {
    setBusy(true);
    try {
      const res = await fetch("/api/g2-preview-quote", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ size: nextSize, giftWrap: nextGift, quantity: nextQty, dir }),
      });
      if (res.ok) {
        const body = (await res.json()) as { totalLabel?: string; final?: boolean; lines?: Array<{ label: string; amountLabel: string }> };
        if (body.totalLabel) {
          setQuote({ totalLabel: body.totalLabel, final: Boolean(body.final), lines: body.lines ?? [] });
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <main
      dir={dir}
      className="dinar-chatgpt mx-auto max-w-5xl space-y-6 px-4 py-6"
      data-testid="g2-harness"
      data-dir={dir}
    >
      <header className="space-y-1">
        <h1 className="text-xl font-bold text-foreground">
          {isLtr ? "G2 Interactive Smart Cards & Product Options" : "معاينة G2: البطاقات الذكية السبع وخيارات المنتج"}
        </h1>
      </header>

      <div className="dinar-action-group space-y-5">
        <OptionsCard
          title={isLtr ? "Tailored Linen Jacket" : "جاكيت كتان فاخر"}
          subtitle={isLtr ? "Prices and availability come from the server" : "الأسعار والتوفر تأتي مباشرة من الخادم"}
          dir={dir}
          busy={busy}
          quantity={qty}
          quote={quote}
          groups={[
            {
              groupId: "color",
              label: isLtr ? "Color" : "اللون",
              style: "SWATCH",
              options: [
                { id: "navy", label: isLtr ? "Navy" : "كحلي", color: "#0b2447", available: true, selected: color === "navy" },
                { id: "sand", label: isLtr ? "Sand" : "رملي", color: "#d6c29f", available: true, selected: color === "sand" },
                { id: "gold", label: isLtr ? "Limited Gold" : "ذهبي محدود", color: "#f2b84b", available: false, selected: false },
              ],
            },
            {
              groupId: "size",
              label: isLtr ? "Size" : "المقاس",
              style: "SIZE",
              options: [
                { id: "m", label: "M", available: true, selected: size === "m" },
                { id: "xl", label: "XL", deltaLabel: isLtr ? "2.500 KWD" : "2.500 د.ك", available: true, selected: size === "xl" },
              ],
            },
            {
              groupId: "addons",
              label: isLtr ? "Add-ons" : "إضافات",
              style: "MULTI",
              options: [
                { id: "gift", label: isLtr ? "Gift wrap" : "تغليف هدية", deltaLabel: isLtr ? "1.000 KWD" : "1.000 د.ك", available: true, selected: giftWrap },
              ],
            },
          ]}
          onSelectOption={(groupId, optionId, selected) => {
            if (groupId === "color") setColor(optionId);
            if (groupId === "size") {
              setSize(optionId);
              void requestServerQuote(optionId, giftWrap, qty);
            }
            if (groupId === "addons" && optionId === "gift") {
              setGiftWrap(selected);
              void requestServerQuote(size, selected, qty);
            }
          }}
          onQuantityChange={(next) => {
            setQty(next);
            void requestServerQuote(size, giftWrap, next);
          }}
          primaryActionLabel={isLtr ? "Add to cart" : "إضافة إلى السلة"}
          onPrimaryAction={() => {}}
        />

        <ProductCard
          title={isLtr ? "Wireless Studio Headphones" : "سماعات استوديو لاسلكية"}
          priceLabel={isLtr ? "45.000 KWD" : "45.000 د.ك"}
          sellerName={isLtr ? "Elite Electronics" : "متجر النخبة"}
          city={isLtr ? "Kuwait City" : "مدينة الكويت"}
          dir={dir}
        />

        <StoreCard
          name={isLtr ? "Elite Electronics" : "متجر النخبة للإلكترونيات"}
          verified
          city={isLtr ? "Hawalli" : "حولي"}
          category={isLtr ? "Electronics" : "إلكترونيات"}
          modeLabel={isLtr ? "Direct inside Jassim" : "البيع داخل جاسم"}
          dir={dir}
          highlights={[
            { id: "h1", title: isLtr ? "Headphones" : "سماعات", priceLabel: isLtr ? "45.000 KWD" : "45.000 د.ك", available: true },
            { id: "h2", title: isLtr ? "Travel Case" : "حافظة سفر", priceLabel: isLtr ? "6.000 KWD" : "6.000 د.ك", available: false },
          ]}
        />

        <ComparisonCard
          title={isLtr ? "Side-by-Side Comparison" : "مقارنة سريعة"}
          dir={dir}
          columns={[
            { key: "price", label: isLtr ? "Price" : "السعر" },
            { key: "warranty", label: isLtr ? "Warranty" : "الضمان" },
          ]}
          items={[
            { id: "c1", title: isLtr ? "Model A" : "الطراز أ", badge: isLtr ? "Best match" : "الأنسب", attributes: { price: "45.000", warranty: isLtr ? "2 years" : "سنتان" } },
            { id: "c2", title: isLtr ? "Model B" : "الطراز ب", attributes: { price: "39.000", warranty: null } },
          ]}
        />

        <ActionCard
          title={isLtr ? "Confirm Selection" : "تأكيد الاختيار"}
          description={isLtr ? "Confirming sends your selection to the server." : "التأكيد يرسل اختيارك إلى الخادم."}
          status={actionStatus}
          dir={dir}
          onConfirm={() => setActionStatus("CONFIRMED")}
          onCancel={() => {}}
        />

        <StatusCard
          title={isLtr ? "Order #501 Status" : "حالة الطلب #501"}
          statusLabel={isLtr ? "Preparing" : "قيد التجهيز"}
          updatedAt="15:45"
          dir={dir}
          steps={[
            { label: isLtr ? "Received" : "تم الاستلام", state: "DONE" },
            { label: isLtr ? "Preparing" : "قيد التجهيز", state: "CURRENT" },
            { label: isLtr ? "Delivery" : "التسليم", state: "PENDING" },
          ]}
        />

        <ResultCard
          title={isLtr ? "Verified Summary" : "ملخص النتيجة"}
          summary={isLtr ? "Your request has been recorded." : "تم تسجيل طلبك بنجاح."}
          dir={dir}
          facts={[{ label: isLtr ? "Reference" : "المرجع", value: "ORD-501", ltr: true }]}
        />
      </div>
    </main>
  );
}

function G3StreamingUxHarness({ dir }: { dir: "rtl" | "ltr" }) {
  const isLtr = dir === "ltr";
  const [phase, setPhase] = useState<StreamUxPhase>("ACTIVE_STREAMING");
  const [streamBody, setStreamBody] = useState(
    isLtr
      ? "Searching verified listings for iPhone 16 Pro (256GB) under 350.000 KWD — reference ORD-2026-99."
      : "شلونك! أبحث لك عن عروض موثوقة لجهاز iPhone 16 Pro بسعر 349.500 KWD وبرمز ORD-2026-99 مع توصيل سريع.",
  );
  const [retryCount, setRetryCount] = useState(0);
  const [blocks, setBlocks] = useState(() =>
    dedupeBlocks([
      {
        type: "SURFACE",
        payload: { resultSetId: "rs-g3-1", card: { surfaceId: "surf-g3-1" }, displaySurface: { label: isLtr ? "Order #99 Status" : "حالة الطلب #99" }, listings: [] },
      } as never,
    ]),
  );

  const longParagraph = isLtr
    ? "This long progressive response verifies layout stability, readable typography, zero scroll jumps, and proper bidirectional isolation for SKUs like SKU-8842-KW and prices such as 125.000 KWD across all seven mobile and desktop viewports."
    : "هذا رد طويل تدريجي يتحقق من ثبات التخطيط ووضوح القراءة وعدم حدوث قفزات مفاجئة في التمرير مع عزل صحيح للرموز مثل SKU-8842-KW والأسعار مثل 125.000 KWD عبر جميع مقاسات الهاتف والكمبيوتر السبعة.";

  return (
    <main
      dir={dir}
      className="dinar-chatgpt mx-auto max-w-5xl space-y-5 px-3 py-5"
      data-testid="g3-harness"
      data-dir={dir}
    >
      <header className="space-y-1">
        <h1 className="text-lg font-bold text-foreground">
          {isLtr ? "G3 Conversation, Reading Loop & Dual Streaming UX" : "معاينة G3: تجربة المحادثة، حلقة القراءة، والبث المزدوج"}
        </h1>
        <div className="flex flex-wrap gap-2 pt-2">
          <button
            type="button"
            className="ds-card-continuity-btn"
            data-testid="g3-trigger-interrupt"
            onClick={() => setPhase("INTERRUPTED")}
          >
            {isLtr ? "Simulate Interrupt" : "محاكاة انقطاع البث"}
          </button>
          <button
            type="button"
            className="ds-card-continuity-btn"
            data-testid="g3-trigger-dup-event"
            onClick={() =>
              setBlocks((prev) =>
                dedupeBlocks([
                  ...prev,
                  {
                    type: "SURFACE",
                    payload: { resultSetId: "rs-g3-1", card: { surfaceId: "surf-g3-1" }, displaySurface: { label: isLtr ? "Order #99 Updated" : "حالة الطلب #99 (محدثة)" }, listings: [] },
                  } as never,
                ]),
              )
            }
          >
            {isLtr ? "Duplicate Card Event" : "حدث بطاقة مكرر"}
          </button>
          <button
            type="button"
            className="ds-card-continuity-btn"
            data-testid="g3-trigger-complete"
            onClick={() => {
              setStreamBody((prev) => `${prev}\n\n${longParagraph}`);
              setPhase("COMPLETED");
            }}
          >
            {isLtr ? "Complete Stream" : "إكمال البث"}
          </button>
        </div>
      </header>

      <StreamStatusBanner
        phase={phase}
        dir={dir}
        onRetry={() => {
          setRetryCount((c) => c + 1);
          setPhase("ACTIVE_STREAMING");
        }}
      />

      <p className="text-xs text-muted-foreground" data-testid="g3-metrics" data-retry-count={retryCount} data-block-count={blocks.length}>
        {isLtr ? `Cards: ${blocks.length} · Retries: ${retryCount}` : `البطاقات: ${blocks.length} · إعادة المحاولة: ${retryCount}`}
      </p>

      <article className="rounded-2xl border border-border bg-card/80 p-4" data-testid="g3-stream-message" data-stream-state={phase.toLowerCase()}>
        <RichText body={streamBody} />
      </article>

      <CardContinuityProvider scopeKey={`g3-preview-${dir}`}>
        <div className="dinar-action-group space-y-4">
          {blocks.map((block, idx) => {
            const label = ((block.payload as { displaySurface?: { label?: string } })?.displaySurface?.label) ?? "Card";
            return (
              <CardContinuitySlot
                key={idx}
                cardKey={resolveCardContinuityKey({ surfaceId: "surf-g3-1" })}
                label={label}
                statusLabel={phase === "COMPLETED" ? (isLtr ? "Synced" : "متزامنة") : (isLtr ? "Live" : "مباشرة")}
                tone="INFO"
                dir={dir}
                preserveMounted
              >
                <StatusCard
                  title={label}
                  statusLabel={phase === "COMPLETED" ? (isLtr ? "Completed" : "مكتملة") : (isLtr ? "In progress" : "قيد التحديث")}
                  dir={dir}
                  steps={[
                    { label: isLtr ? "Query understood" : "فهم الطلب", state: "DONE" },
                    { label: isLtr ? "Verified data fetched" : "جلب البيانات الموثوقة", state: phase === "COMPLETED" ? "DONE" : "CURRENT" },
                  ]}
                />
              </CardContinuitySlot>
            );
          })}
        </div>
      </CardContinuityProvider>
    </main>
  );
}

function G4DealAgreementHarness({ dir }: { dir: "rtl" | "ltr" }) {
  const isLtr = dir === "ltr";
  const [lastDealCmd, setLastDealCmd] = useState("");
  const [selectedAgreementId, setSelectedAgreementId] = useState<string | null>(null);
  const [acceptedV2, setAcceptedV2] = useState(false);

  const dealCard: DealCard = {
    kind: "DEAL_CARD",
    orderId: "ord-g4-1",
    orderReference: "ORD-G4-1",
    viewerRole: "BUYER",
    status: "AWAITING_AGREEMENT",
    statusLabel: isLtr ? "Awaiting agreement" : "بانتظار الاتفاق",
    countryName: "الكويت",
    currency: "KWD",
    title: "كاميرا احترافية مع عدسة 50mm",
    imageUrl: null,
    sellerName: "متجر العدسة",
    buyerName: "أحمد",
    items: [{ title: "كاميرا احترافية مع عدسة 50mm", quantity: 1, unitPrice: "180.000", total: "180.000" }],
    quantity: 1,
    subtotal: "180.000",
    total: "180.000",
    delivery: { method: "PICKUP", status: "PENDING" },
    acceptedMethods: [
      { code: "CASH_ON_DELIVERY", label: "الدفع عند الاستلام", kind: "COD", available: true },
      { code: "BANK_TRANSFER", label: "تحويل بنكي مباشر", kind: "DIRECT", available: true },
    ],
    proposal: { code: "BANK_TRANSFER", label: "تحويل بنكي مباشر", by: "SELLER", awaiting: "BUYER" },
    agreedMethod: null,
    approvals: { seller: true, buyer: false },
    instructions: null,
    instructionsAvailable: false,
    instructionsState: "NOT_SHARED_YET",
    cod: null,
    payment: { verification: "NONE", platformVerified: false },
    actions: ["ACCEPT_PROPOSAL", "CANCEL"],
    commission: null,
    notice: "يتم الدفع مباشرة بين الطرفين وفق الاتفاق.",
  };

  const agreements: AgreementRow[] = [
    {
      id: "ag-g4-1",
      version: 1,
      termsDigest: "a1b2c3d4e5f60718293a",
      accepted: true,
      acceptance: { acceptedAt: "2026-11-05T10:00:00.000Z" },
      terms: {
        mode: "SIMULATION_ONLY",
        attributionPolicy: "CLICK_SNAPSHOT",
        currency: "KWD",
        commission: { kind: "PERCENTAGE", basisPoints: 500 },
        attributionWindowSeconds: 86400,
        reportingGraceSeconds: 3600,
        effectiveFrom: "2026-11-01T00:00:00.000Z",
        effectiveUntil: null,
        eligibleEvents: ["PURCHASE_COMPLETED"],
        refundPolicy: "PRO_RATA_ELIGIBLE_BASE",
        rounding: "HALF_UP",
        settlementDueDays: 14,
        paymentTerms: "التسوية خلال 14 يومًا.",
        cancellationPolicy: "تُعكس العمولة عند الإلغاء.",
        excludedProductIds: [],
        excludedCategoryIds: [],
        categoryRates: [],
        termsText: "نص اتفاقية النسخة الأولى الكامل.",
        attributionNotice: "يُشارك معرّف الإحالة دون بيانات شخصية.",
        privacyPolicyVersion: "v2.1",
      },
    },
    {
      id: "ag-g4-2",
      version: 2,
      termsDigest: "9f8e7d6c5b4a3210fedc",
      accepted: acceptedV2,
      acceptance: acceptedV2 ? { acceptedAt: "2026-12-01T16:30:00.000Z" } : null,
      terms: {
        mode: "SIMULATION_ONLY",
        attributionPolicy: "CLICK_SNAPSHOT",
        currency: "KWD",
        commission: { kind: "PERCENTAGE", basisPoints: 750 },
        attributionWindowSeconds: 172800,
        reportingGraceSeconds: 3600,
        effectiveFrom: "2026-12-01T00:00:00.000Z",
        effectiveUntil: null,
        eligibleEvents: ["PURCHASE_COMPLETED", "BOOKING_CONFIRMED"],
        refundPolicy: "PRO_RATA_ELIGIBLE_BASE",
        rounding: "HALF_UP",
        settlementDueDays: 30,
        paymentTerms: "التسوية خلال 30 يومًا من تأكيد التحويل.",
        cancellationPolicy: "تُعكس العمولة عند الإلغاء.",
        excludedProductIds: ["SKU-EXCL-1"],
        excludedCategoryIds: [],
        categoryRates: [],
        termsText: "نص اتفاقية النسخة الثانية المحدّث بالكامل مع البنود التجارية والخصوصية.",
        attributionNotice: "يُشارك معرّف الإحالة دون بيانات شخصية.",
        privacyPolicyVersion: "v2.2",
      },
    },
  ];

  return (
    <main
      dir={dir}
      className="dinar-chatgpt mx-auto max-w-5xl space-y-6 px-3 py-5"
      data-testid="g4-harness"
      data-dir={dir}
    >
      <header className="space-y-1">
        <h1 className="text-lg font-bold text-foreground">
          {isLtr ? "G4 Deal Card & Agreement Card Showcase" : "معاينة G4: بطاقة الصفقة وبطاقة الاتفاق"}
        </h1>
        <p className="text-xs text-muted-foreground" data-testid="g4-last-cmd">
          {lastDealCmd || "—"}
        </p>
      </header>

      <DealCardPanel card={dealCard} active dir={dir} onSend={(cmd) => setLastDealCmd(cmd)} />

      <ConnectAgreementsList
        agreements={agreements}
        dir={dir}
        selectedId={selectedAgreementId}
        onSelect={setSelectedAgreementId}
        onAccept={() => {
          setAcceptedV2(true);
          setSelectedAgreementId(null);
        }}
      />
    </main>
  );
}

export default function SmartStorePreview() {
  const params = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
  if (params?.get("g1") === "1") {
    const dir = params.get("dir") === "ltr" ? "ltr" : "rtl";
    return <G1UnifiedCardHarness dir={dir} />;
  }
  if (params?.get("g2") === "1") {
    const dir = params.get("dir") === "ltr" ? "ltr" : "rtl";
    return <G2SmartCardsHarness dir={dir} />;
  }
  if (params?.get("g3") === "1") {
    const dir = params.get("dir") === "ltr" ? "ltr" : "rtl";
    return <G3StreamingUxHarness dir={dir} />;
  }
  if (params?.get("g4") === "1") {
    const dir = params.get("dir") === "ltr" ? "ltr" : "rtl";
    return <G4DealAgreementHarness dir={dir} />;
  }

  const [listingId, setListingId] = useState("");
  const [live, setLive] = useState<SmartStoreCard>();
  const [error, setError] = useState("");
  const [paymentStatus, setPaymentStatus] = useState<InChatPaymentState>("AVAILABLE");

  const issue = async () => {
    setError("");
    const response = await fetch("/api/smart-store/cards", {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ listingIds: [listingId.trim()] }),
    });
    const parsed = SmartStoreCard.safeParse(await response.json().catch(() => null));
    if (parsed.success) setLive(parsed.data);
    else setError("تعذر إنشاء البطاقة (سجّل الدخول واستخدم معرّف منتج منشور).");
  };

  if (typeof window !== "undefined" && new URLSearchParams(window.location.search).has("cards")) {
    return (
      <main dir="rtl" className="mx-auto max-w-4xl space-y-8 px-4 py-8">
        <ServerCards />
      </main>
    );
  }

  return (
    <main dir="rtl" className="mx-auto max-w-4xl space-y-8 px-4 py-8">
      <header className="rounded-2xl border border-amber-400/35 bg-gradient-to-l from-[#071830] via-[#0f3063] to-[#081d3b] p-5 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.22),0_18px_42px_-14px_rgba(0,0,0,0.55)]">
        <h1 className="text-xl font-extrabold tracking-tight">
          مركز معاينة بطاقات جاسم التفاعلية (إصدار Apple المصقول)
        </h1>
        <p className="mt-1 text-xs text-sky-100/85">
          يجمع كل البطاقات التفاعلية داخل المحادثة: المتجر المصغّر، الاستوديو اللانهائي ثلاثي الطبقات، الدفع، التتبع المباشر، الربط الفوري، و«جاسم روح بيع لي».
        </p>
      </header>

      {/* 1. Universal Infinite Card Studio (Burger, Mannequin, Watch) */}
      <section className="space-y-4" aria-label="محرك البطاقات اللانهائي">
        <div>
          <h2 className="text-base font-extrabold text-foreground">
            1. استوديو البطاقات التفاعلية اللانهائي (Burger · Mannequin · Watch Studio)
          </h2>
          <p className="text-xs text-muted-foreground">
            تدرجات ثلاثية الأبعاد وفيزياء نابض حقيقية (Framer Motion layout) لكل طبقة وقطعة ولون.
          </p>
        </div>
        <div className="grid gap-5 md:grid-cols-2">
          {INFINITE_CARD_DEMO_SPECS.map((spec) => (
            <UniversalCardEngine key={spec.cardId} spec={spec} />
          ))}
        </div>
      </section>

      {/* 2. Jassim Go-Sell Smart Marketing Manager Card */}
      <section className="space-y-3" aria-label="جاسم روح بيع لي">
        <h2 className="text-base font-extrabold text-foreground">
          2. بطاقة «جاسم روح بيع لي» (Jassim Ads Smart Mandate)
        </h2>
        <JassimGoSellCard
          merchantName="متجر النخبة للإلكترونيات"
          budgetLabel="45.000 KWD"
          durationLabel="7 أيام"
          adHeadline="عروض حصرية في الكويت — توصيل فوري وضمان رسمي"
          adBody="اكتشف أحدث الأجهزة الذكية بأسعار معتمدة مباشرة من المتجر داخل محادثة جاسم."
          opportunities={[
            {
              listingId: "demo-1",
              title: "سماعة لاسلكية احترافية عازلة للضوضاء",
              placementLabel: "إعلان مميز + مطابقة الطلبات",
              rationaleAr: "المخزون متوفر (14 قطعة) والطلب نشط في فئة السماعات هذا الأسبوع.",
              demandBadge: "+24 طلب بحث نشط في السوق",
            },
          ]}
          analytics={{ impressions: 1420, clicks: 118, ctrLabel: "8.3%", attributedOrders: 9 }}
        />
      </section>

      {/* 3. Single-Conversation Live Delivery Tracker & Instant URL Connect */}
      <section className="space-y-4" aria-label="التتبع المباشر والربط الفوري">
        <h2 className="text-base font-extrabold text-foreground">
          3. التتبع الحي للمندوب والربط الفوري بالرابط داخل المحادثة
        </h2>
        <div className="grid gap-5 md:grid-cols-2">
          <LiveDeliveryTrackerCard
            orderRef="ORD-8492"
            merchantName="برغر فاكتوري · فرع السالمية"
            status="OUT_FOR_DELIVERY"
            etaLabel="11 دقيقة"
            remainingKmLabel="2.4 كم"
            progressPercent={68}
            courierName="كابتن فهد العتيبي"
            courierRating={4.9}
            courierPhone="+96550000000"
            pickupCoords={{ lat: 29.3375, lng: 48.0758 }}
            courierCoords={{ lat: 29.3482, lng: 48.0612 }}
            dropoffCoords={{ lat: 29.3591, lng: 48.0495 }}
          />
          <ConnectUrlQuickCard />
        </div>
      </section>

      {/* 4. In-Chat Payment 6-State Interactive Preview */}
      <section className="space-y-3" aria-label="بطاقة الدفع داخل المحادثة">
        <h2 className="text-base font-extrabold text-foreground">
          4. بطاقة الدفع داخل المحادثة (الحالات الست الكاملة)
        </h2>
        <div className="flex flex-wrap gap-2">
          {PAYMENT_PREVIEW_STATES.map((item) => (
            <button
              key={item.status}
              type="button"
              onClick={() => setPaymentStatus(item.status)}
              data-testid={`preview-payment-state-${item.status}`}
              className={`pressable min-h-9 rounded-full border px-3 text-xs font-semibold transition ${
                paymentStatus === item.status
                  ? "border-amber-400 bg-amber-500/15 text-foreground"
                  : "border-border bg-card text-muted-foreground"
              }`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <InChatPaymentCard
          state={paymentStatus}
          merchantName="متجر جاسم كونيكت الموثّق"
          amountLabel="29.500 د.ك (معاينة تجريبية)"
          referenceId="PAY-DEMO-2049"
          timestampLabel="اليوم · 10:42 م"
          methods={["بطاقة بنكية", "Apple Pay"]}
        />
      </section>

      {/* 5. Live Smart Store Card from Listing ID */}
      <section className="space-y-2 rounded-2xl border border-border bg-card/90 p-4 shadow-xs">
        <h2 className="font-bold">5. بطاقة متجر حية من منتج منشور</h2>
        <div className="flex gap-2">
          <input
            aria-label="معرّف المنتج"
            className="flex-1 rounded-xl border border-border bg-background px-3 py-2 text-sm"
            value={listingId}
            onChange={(event) => setListingId(event.target.value)}
          />
          <button
            type="button"
            className="pressable rounded-xl border border-amber-400/50 bg-amber-500/15 px-4 text-xs font-bold text-foreground"
            onClick={issue}
          >
            إنشاء
          </button>
        </div>
        {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
        {live && <LiveCard key={live.cardId} initial={live} />}
      </section>

      {/* 6. All 9 Canonical Smart Store Verticals */}
      <div className="space-y-6">
        {Object.values(SMART_STORE_FIXTURES).map((card) => (
          <section key={card.cardId} aria-label={card.vertical} className="space-y-1.5">
            <h2 className="text-xs font-semibold text-muted-foreground">
              {card.vertical} — بيانات تجريبية للقراءة فقط
            </h2>
            <SmartStoreCardView card={card} />
          </section>
        ))}
      </div>
    </main>
  );
}
