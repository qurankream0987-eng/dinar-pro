import React from "react";
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import {
  CommercialClarityStrip,
  deriveCommercialClarity,
} from "../src/features/ai/CommercialClarityStrip";
import { SellerDraftHelper } from "../src/features/ai/SellerDraftHelper";

test("G-UX-03.1 Proposed counter-offer is explicitly marked PROPOSED (never confused with a confirmed agreement)", () => {
  const clarity = deriveCommercialClarity({
    view: "STATUS",
    negotiationId: "neg-1",
    title: "لابتوب للأعمال",
    role: "BUYER",
    status: "COUNTERED",
    currency: "JOD",
    listedPrice: "450",
    offerAmount: "400",
    counterAmount: "425",
    quantity: 1,
    decisions: ["ACCEPT", "COUNTER", "REJECT"],
  });
  assert.equal(clarity.agreementClass, "PROPOSED");
  assert.equal(clarity.acceptedConfirmed, false);
  assert.match(clarity.offerOwnerAr, /البائع/);
  assert.equal(clarity.historyStepsAr.length, 3);
  assert.match(clarity.nextStepAr, /قبول العرض/);

  const html = renderToStaticMarkup(
    <CommercialClarityStrip
      negotiation={{
        view: "STATUS",
        title: "لابتوب للأعمال",
        role: "BUYER",
        status: "COUNTERED",
        currency: "JOD",
        listedPrice: "450",
        offerAmount: "400",
        counterAmount: "425",
        decisions: ["ACCEPT", "REJECT"],
      }}
      dir="rtl"
    />,
  );
  assert.match(html, /data-agreement-class="PROPOSED"/);
  assert.match(html, /data-accepted="false"/);
  assert.match(html, /عرض مقترح — لم يُؤكَّد اتفاق بعد/);
  assert.match(html, /commercial-negotiation-timeline/);
});

test("G-UX-03.2 Only status === ACCEPTED produces CONFIRMED_AGREEMENT with official agreed price", () => {
  const clarity = deriveCommercialClarity({
    view: "STATUS",
    title: "كنبة زاوية",
    role: "SELLER",
    status: "ACCEPTED",
    currency: "JOD",
    listedPrice: "320",
    offerAmount: "290",
    agreedAmount: "290",
  });
  assert.equal(clarity.agreementClass, "CONFIRMED_AGREEMENT");
  assert.equal(clarity.acceptedConfirmed, true);
  assert.match(clarity.currentOfferAr, /290 JOD/);
});

test("G-UX-03.3 SellerDraftHelper provides honest non-misleading description & fulfilment prompts", () => {
  const descHtml = renderToStaticMarkup(
    <SellerDraftHelper draftStep="description" active onSend={() => undefined} />,
  );
  assert.match(descHtml, /حالة المنتج بصدق/);
  assert.match(descHtml, /توضيح أي ملاحظات أو خدوش/);

  const fulHtml = renderToStaticMarkup(
    <SellerDraftHelper draftStep="fulfilment" active onSend={() => undefined} />,
  );
  assert.match(fulHtml, /توصيل داخل المدينة/);
});
