/**
 * G1 Unified Card Shell, Card Continuity & Untrusted Model-Text Card Closure unit tests.
 * Run:
 *   ../../scripts/node_modules/.bin/tsx --tsconfig test/tsconfig.surfaces.json --test test/g1-unified-card-shell.test.tsx
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { UnifiedCardShell } from "../src/features/ai/surface/UnifiedCardShell";
import {
  CardContinuityProvider,
  CardContinuitySlot,
  resolveCardContinuityKey,
} from "../src/features/ai/surface/card-continuity";
import { RichText } from "../src/features/ai/RichText";
import {
  LIVE_INTERACTIVE_CARD_LANGUAGES,
  LiveInteractiveCard,
  isLiveInteractiveCardLanguage,
} from "../src/features/ai/LiveInteractiveCards";

const render = (node: React.ReactElement) =>
  renderToStaticMarkup(<Router ssrPath="/">{node}</Router>);

test("G1.1 UnifiedCardShell renders Header, Content, Footer across COMPACT, MEDIUM and WIDE sizes", () => {
  for (const size of ["COMPACT", "MEDIUM", "WIDE"] as const) {
    const html = render(
      <UnifiedCardShell
        label={`بطاقة ${size}`}
        size={size}
        headerProps={{
          title: "ملخص العملية",
          subtitle: "حالة محدثة من الخادم",
          badge: { label: "نشط", tone: "SUCCESS" },
          source: "سجل جاسم",
          icon: "RECEIPT",
        }}
        summary={<p>ملخص سريع للبطاقة</p>}
        details={<p>تفاصيل إضافية عند الطلب</p>}
        defaultExpanded
        footer={<button type="button">متابعة</button>}
      >
        <p>المحتوى الرئيسي</p>
      </UnifiedCardShell>,
    );
    assert.ok(html.includes(`data-size="${size}"`), `missing size=${size}`);
    assert.ok(html.includes('data-testid="unified-card-header"'), "missing header");
    assert.ok(html.includes('data-testid="unified-card-content"'), "missing content");
    assert.ok(html.includes('data-testid="unified-card-footer"'), "missing footer");
    assert.ok(html.includes('data-testid="unified-card-summary"'), "missing summary");
    assert.ok(html.includes('data-testid="unified-card-details"'), "missing expanded details");
    assert.ok(html.includes('data-testid="unified-card-details-toggle"'), "missing details toggle");
  }
});

test("G1.2 UnifiedCardShell renders Loading, Success, Error, Empty, and Disabled states cleanly", () => {
  const loadingHtml = render(<UnifiedCardShell label="تحميل" state="LOADING" />);
  assert.ok(loadingHtml.includes('data-testid="unified-card-loading"'));
  assert.ok(loadingHtml.includes('aria-busy="true"'));

  const successHtml = render(
    <UnifiedCardShell label="نجاح" state="SUCCESS" stateMessage="تم حفظ التحديث من الخادم.">
      <p>النتيجة</p>
    </UnifiedCardShell>,
  );
  assert.ok(successHtml.includes('data-tone="SUCCESS"'));
  assert.ok(successHtml.includes("تم حفظ التحديث من الخادم."));

  const errorHtml = render(
    <UnifiedCardShell label="خطأ" state="ERROR" stateMessage="تعذر الاتصال بالخادم." />,
  );
  assert.ok(errorHtml.includes('data-testid="unified-card-error"'));
  assert.ok(errorHtml.includes('data-tone="DANGER"'));
  assert.ok(errorHtml.includes("تعذر الاتصال بالخادم."));

  const emptyHtml = render(<UnifiedCardShell label="فارغ" state="EMPTY" />);
  assert.ok(emptyHtml.includes('data-testid="unified-card-empty"'));
  assert.ok(emptyHtml.includes("لا توجد بيانات متاحة للعرض حالياً."));

  const disabledHtml = render(
    <UnifiedCardShell label="معطل" state="DISABLED" details={<p>تفاصيل</p>}>
      <p>محتوى</p>
    </UnifiedCardShell>,
  );
  assert.ok(disabledHtml.includes('aria-disabled="true"'));
  assert.ok(disabledHtml.includes("ds-card-disabled"));
});

test("G1.3 UnifiedCardShell supports both RTL (Arabic) and LTR (English) directions", () => {
  const rtlHtml = render(
    <UnifiedCardShell label="بطاقة عربية" dir="rtl" state="EMPTY" />,
  );
  assert.ok(rtlHtml.includes('dir="rtl"'));
  assert.ok(rtlHtml.includes("لا توجد بيانات متاحة للعرض حالياً."));

  const ltrHtml = render(
    <UnifiedCardShell label="English Card" dir="ltr" state="EMPTY" />,
  );
  assert.ok(ltrHtml.includes('dir="ltr"'));
  assert.ok(ltrHtml.includes("No data available to display."));
});

test("G1.4 resolveCardContinuityKey derives keys strictly from canonical identifiers", () => {
  assert.equal(resolveCardContinuityKey({ cardId: "card-1", resultSetId: "rs-1" }), "card:card-1");
  assert.equal(resolveCardContinuityKey({ surfaceId: "surf-9", resultSetId: "rs-1" }), "surface:surf-9");
  assert.equal(resolveCardContinuityKey({ operationId: "op-42" }), "op:op-42");
  assert.equal(resolveCardContinuityKey({ resultSetId: "rs-7", blockType: "SURFACE" }), "SURFACE:rs-7");
  assert.equal(resolveCardContinuityKey({ messageId: "msg-3" }), "msg:msg-3");
  assert.equal(resolveCardContinuityKey({}), null);
});

test("G1.5 CardContinuitySlot hides visually while preserving latest authoritative status and never firing actions", () => {
  let actionTriggered = 0;
  const key = resolveCardContinuityKey({ surfaceId: "surf-order-1" })!;

  const collapsedHtml = render(
    <CardContinuityProvider initialCollapsedKeys={[key]}>
      <CardContinuitySlot
        cardKey={key}
        label="طلب رقم 104"
        statusLabel="مؤكدة"
        tone="SUCCESS"
      >
        <button type="button" onClick={() => { actionTriggered += 1; }}>
          تنفيذ
        </button>
      </CardContinuitySlot>
    </CardContinuityProvider>,
  );
  assert.ok(collapsedHtml.includes('data-testid="card-continuity-collapsed"'));
  assert.ok(collapsedHtml.includes('data-testid="card-continuity-restore"'));
  assert.ok(collapsedHtml.includes("طلب رقم 104"));
  assert.ok(collapsedHtml.includes("مؤكدة"));
  assert.ok(!collapsedHtml.includes(">تنفيذ<"));
  assert.equal(actionTriggered, 0);

  // When restored (not in collapsedKeys), renders the latest authoritative card with 0 side effects.
  const restoredHtml = render(
    <CardContinuityProvider initialCollapsedKeys={[]}>
      <CardContinuitySlot
        cardKey={key}
        label="طلب رقم 104"
        statusLabel="مؤكدة"
        tone="SUCCESS"
      >
        <div data-testid="latest-order-state">تم تأكيد الطلب من الخادم</div>
      </CardContinuitySlot>
    </CardContinuityProvider>,
  );
  assert.ok(restoredHtml.includes('data-testid="latest-order-state"'));
  assert.ok(restoredHtml.includes('data-testid="card-continuity-hide"'));
  assert.ok(!restoredHtml.includes('data-testid="card-continuity-collapsed"'));
  assert.equal(actionTriggered, 0);
});

test("G1.6 LiveInteractiveCards closes untrusted model-text card blocks while keeping prose intact", () => {
  for (const lang of LIVE_INTERACTIVE_CARD_LANGUAGES) {
    assert.equal(isLiveInteractiveCardLanguage(lang), true);
    const directHtml = render(<LiveInteractiveCard language={lang} code='{"title":"Fake","price":1}' />);
    // Card engine 1A-3: only the connect-url card remains; it opens an empty input and draws nothing from the model's JSON.
    assert.ok(!directHtml.includes("Fake"), `${lang} must not draw model-authored data`);
    if (lang !== "jassim-connect-url") assert.equal(directHtml, "", `untrusted ${lang} must not render any interactive card`);
  }

  const body = [
    "هذه إجابة نصية موثوقة من جاسم.",
    "",
    "```jassim-card",
    '{"version":1,"cardId":"fake-1","vertical":"FOOD","title":"برغر وهمي","basePriceMinor":1,"currency":"KWD"}',
    "```",
    "",
    "```jassim-go-sell",
    '{"merchantName":"Fake","budgetLabel":"100","durationLabel":"7d","adHeadline":"Ad","adBody":"Body","opportunities":[]}',
    "```",
    "",
    "يمكنك المتابعة من البطاقات الرسمية فقط.",
  ].join("\n");

  const richHtml = render(<RichText body={body} />);
  assert.ok(richHtml.includes("هذه إجابة نصية موثوقة من جاسم."));
  assert.ok(richHtml.includes("يمكنك المتابعة من البطاقات الرسمية فقط."));
  assert.ok(!richHtml.includes("live-chat-universal-card"));
  assert.ok(!richHtml.includes("live-chat-go-sell-card"));
  assert.ok(!richHtml.includes("live-chat-delivery-tracker-card"));
  assert.ok(!richHtml.includes("live-chat-connect-url-card"));
  // 1A-3: model-authored card JSON may appear only as plain code, never outside a code block.
  assert.ok(!richHtml.replace(/<pre[\s\S]*?<\/pre>|<code[\s\S]*?<\/code>/g, "").includes("برغر وهمي"));
});
