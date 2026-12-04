/**
 * P2.4 — the buyer's payment recommendation inside Google's deal card. Server-built text; the card
 * shows it to the buyer only and only before a method is agreed. Run:
 *   ../../scripts/node_modules/.bin/tsx --tsconfig test/tsconfig.surfaces.json --test test/p2-payment-recommendation.test.tsx
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { DealCardPanel, type DealCard } from "../src/features/ai/DealCardPanel";

const render = (node: React.ReactElement) => renderToStaticMarkup(<Router>{node}</Router>);
const sampleDeal = (overrides: Partial<DealCard> = {}): DealCard => ({
  kind: "DEAL_CARD",
  orderId: "ord-401",
  orderReference: "ORD-401",
  viewerRole: "BUYER",
  status: "AWAITING_AGREEMENT",
  statusLabel: "بانتظار الاتفاق",
  countryName: "الكويت",
  currency: "KWD",
  title: "كاميرا احترافية مع عدسة",
  imageUrl: null,
  sellerName: "متجر العدسة",
  buyerName: "أحمد",
  items: [{ title: "كاميرا احترافية مع عدسة", quantity: 1, unitPrice: "180.000", total: "180.000" }],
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
  ...overrides,
});
const recommendation = {
  kindLabel: "سيارة",
  crossCountry: true,
  suggested: { code: "BANK_TRANSFER", label: "تحويل بنكي مباشر" },
  excluded: [{ code: "CLIQ", label: "كليك (CliQ)", reason: "نظام محلي في الأردن" }],
  text: "البائع يقبل تحويل بنكي مباشر. للسيارة أقترح تحويل بنكي مباشر بدل حمل مبلغ نقدي كبير. أنت في السعودية والصفقة في الأردن؛ لذلك لم أقترح كليك (CliQ).",
};

test("P2-REC-1 the buyer sees Jassim's suggestion with its reason, before any method is agreed", () => {
  const html = render(<DealCardPanel card={sampleDeal({ recommendation })} active onSend={() => {}} />);
  assert.ok(html.includes('data-testid="deal-payment-recommendation" data-suggested="BANK_TRANSFER"'));
  assert.ok(html.includes("اقتراح جاسم (سيارة)"));
  assert.ok(html.includes("لذلك لم أقترح كليك"));
});

test("P2-REC-2 hidden from the seller, after agreement, and when the server sent none", () => {
  for (const card of [
    sampleDeal({ recommendation, viewerRole: "SELLER" }),
    sampleDeal({ recommendation, agreedMethod: { code: "BANK_TRANSFER", label: "تحويل بنكي مباشر", kind: "DIRECT", available: true } }),
    sampleDeal({ recommendation: null }),
    sampleDeal(),
  ]) assert.ok(!render(<DealCardPanel card={card} active onSend={() => {}} />).includes("deal-payment-recommendation"));
});
