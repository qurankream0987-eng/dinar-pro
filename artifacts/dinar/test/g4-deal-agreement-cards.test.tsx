/**
 * G4 Deal Card (#11) & Agreement Card (#12) unit tests.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import { DealCardPanel, type DealCard } from "../src/features/ai/DealCardPanel";
import { deriveDealStages } from "../src/features/ai/deal-card-stages";
import { diffConnectAgreements, formatDurationAr } from "../src/features/agreement-diff";
import { ConnectAgreementsList, type AgreementRow } from "../src/features/ConnectAgreements";
import type { ConnectAgreement } from "@workspace/api-zod/connect-platform";

const render = (node: React.ReactElement) =>
  renderToStaticMarkup(<Router ssrPath="/">{node}</Router>);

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

const baseAgreementTerms = (overrides: Partial<ConnectAgreement> = {}): ConnectAgreement => ({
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
  paymentTerms: "التسوية خلال 14 يومًا من تأكيد التحويل.",
  cancellationPolicy: "تُعكس العمولة عند الإلغاء الكامل.",
  excludedProductIds: [],
  excludedCategoryIds: [],
  categoryRates: [],
  termsText: "نص اتفاقية تفصيلي طويل يشرح جميع البنود القانونية والتشغيلية بين الشريك والمنصة.",
  attributionNotice: "يُشارك معرّف الإحالة دون بيانات المشتري الشخصية.",
  privacyPolicyVersion: "v2.1",
  ...overrides,
});

test("G4.1 deriveDealStages reflects awaiting, executing, completed, cancelled, and disputed states", () => {
  const awaiting = deriveDealStages(sampleDeal());
  assert.equal(awaiting.length, 4);
  assert.equal(awaiting[0]!.state, "DONE");
  assert.equal(awaiting[1]!.state, "CURRENT");
  assert.equal(awaiting[2]!.state, "PENDING");

  const completed = deriveDealStages(
    sampleDeal({
      status: "COMPLETED",
      agreedMethod: { code: "CASH_ON_DELIVERY", label: "نقدًا", kind: "COD" },
      approvals: { seller: true, buyer: true },
    }),
  );
  assert.equal(completed.every((s) => s.state === "DONE"), true);

  const cancelled = deriveDealStages(sampleDeal({ status: "CANCELLED" }));
  assert.equal(cancelled.length, 3);
  assert.ok(cancelled[2]!.label.includes("إلغاء"));
});

test("G4.2 DealCardPanel renders timeline, parties, viewer role, and respects server actions & inactive state", () => {
  const activeHtml = render(<DealCardPanel card={sampleDeal()} active onSend={() => {}} />);
  assert.ok(activeHtml.includes('data-testid="deal-card-panel"'));
  assert.ok(activeHtml.includes('data-testid="deal-stages-timeline"'));
  assert.ok(activeHtml.includes('data-testid="deal-parties-summary"'));
  assert.ok(activeHtml.includes('data-testid="deal-viewer-role"'));
  assert.ok(activeHtml.includes("أنت المشتري"));
  assert.ok(activeHtml.includes("موافق"));
  assert.ok(activeHtml.includes("أرفض"));

  const inactiveHtml = render(<DealCardPanel card={sampleDeal()} active={false} onSend={() => {}} />);
  assert.ok(!inactiveHtml.includes(">إلغاء اتفاق الدفع<"));
});

test("G4.3 diffConnectAgreements & formatDurationAr detect version changes cleanly", () => {
  assert.equal(formatDurationAr(86400), "1 يوم (86400 ثانية)");
  assert.equal(formatDurationAr(7200), "2 ساعات (7200 ثانية)");

  const v1 = baseAgreementTerms();
  const v2 = baseAgreementTerms({
    commission: { kind: "PERCENTAGE", basisPoints: 750 },
    settlementDueDays: 30,
    privacyPolicyVersion: "v2.2",
  });
  const diffs = diffConnectAgreements(v1, v2);
  assert.equal(diffs.length, 3);
  assert.ok(diffs.some((d) => d.key === "commission" && d.before.includes("5%") && d.after.includes("7.5%")));
  assert.ok(diffs.some((d) => d.key === "settlementDueDays" && d.after.includes("30")));
  assert.ok(diffs.some((d) => d.key === "privacyPolicyVersion" && d.after === "v2.2"));
});

test("G4.4 ConnectAgreementsList renders structured sections, version diff, accepted vs pending badges & collapsed long text", () => {
  const rows: AgreementRow[] = [
    {
      id: "ag-1",
      version: 1,
      termsDigest: "abcdef1234567890abcdef",
      terms: baseAgreementTerms(),
      accepted: true,
      acceptance: { acceptedAt: "2026-11-05T10:00:00.000Z" },
    },
    {
      id: "ag-2",
      version: 2,
      termsDigest: "99998888777766665555",
      terms: baseAgreementTerms({
        commission: { kind: "PERCENTAGE", basisPoints: 750 },
        settlementDueDays: 30,
      }),
      accepted: false,
      acceptance: null,
    },
  ];

  const html = render(
    <ConnectAgreementsList
      agreements={rows}
      selectedId={null}
      onSelect={() => {}}
      onAccept={() => {}}
    />,
  );
  assert.ok(html.includes('data-testid="agreement-card-v1"'));
  assert.ok(html.includes('data-testid="agreement-card-v2"'));
  assert.ok(html.includes("متفق عليها ومقبولة"));
  assert.ok(html.includes("بانتظار موافقة المالك"));
  assert.ok(html.includes('data-testid="agreement-version-diff-v2"'));
  assert.ok(html.includes('data-testid="agreement-section-commission"'));
  assert.ok(html.includes('data-testid="agreement-section-windows"'));
  assert.ok(html.includes('data-testid="agreement-section-policies"'));
  assert.ok(html.includes('data-testid="agreement-section-legal"'));
  // Long text is collapsed by default for readability
  assert.ok(html.includes('data-testid="agreement-long-text-toggle"'));
  assert.ok(!html.includes('data-testid="agreement-long-text-body"'));
});
