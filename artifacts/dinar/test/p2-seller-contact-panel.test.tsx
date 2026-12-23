/** P2 seller contact panel: consented details only, unverified label unless the server verified. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { SellerContactPanel } from "../src/features/listing/SellerContactPanel";

test("P2.1 nothing without consented details", () => {
  assert.equal(renderToStaticMarkup(<SellerContactPanel contact={undefined} sellerName="س" />), "");
  assert.equal(renderToStaticMarkup(<SellerContactPanel contact={{ phone: null, whatsapp: null, phoneVerified: false, consentedAt: "2026-12-04T00:00:00.000Z" }} sellerName="س" />), "");
});

test("P2.2 a number is shown as the seller's own; WhatsApp only when consented", () => {
  const html = renderToStaticMarkup(<SellerContactPanel contact={{ phone: "+962791234567", whatsapp: null, phoneVerified: false, consentedAt: "2026-12-04T00:00:00.000Z" }} sellerName="سامي" />);
  assert.ok(html.includes("رقم اعتمده البائع"));
  assert.ok(html.includes('href="tel:+962791234567"'));
  assert.ok(!html.includes("wa.me"));
  assert.ok(html.includes("جاسم لا يستلم المال"));
});

test("P2.3 a number is never called verified in words (owner rule, JassimAI 1.0)", () => {
  const html = renderToStaticMarkup(<SellerContactPanel contact={{ phone: "+962791234567", whatsapp: "+962791234567", phoneVerified: true, consentedAt: "2026-12-04T00:00:00.000Z" }} sellerName="سامي" />);
  assert.ok(html.includes('data-verified="true"') && html.includes("رقم اعتمده البائع") && !/متحقق|موثق/u.test(html));
  assert.ok(html.includes('href="https://wa.me/962791234567"'));
});
