import { test } from "node:test";
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OfferAmountForm, isOfferAmount } from "../src/features/ai/OfferAmountForm";
import { adviceChipLabel } from "../src/features/ai/SmartSurfaces";

test("«قدّم عرض سعر» opens a field for the amount, with the asking price beside it", () => {
  const html = renderToStaticMarkup(<OfferAmountForm ask={{ currencyCode: "JOD", price: "260.000 JOD" }} onSend={() => undefined} />);
  assert.match(html, /عرضك \(JOD\)/u);
  assert.match(html, /السعر المعلن 260\.000 JOD/u);
  assert.match(html, /inputMode="decimal"/iu);
  assert.match(html, /disabled=""[^>]*>راجع العرض/u, "nothing is sent without an amount");
  assert.equal(isOfferAmount(undefined), false);
  assert.equal(adviceChipLabel({ kind: "CLARIFICATION_REQUIRED", offerAmount: { currencyCode: "JOD" } }), undefined);
});
