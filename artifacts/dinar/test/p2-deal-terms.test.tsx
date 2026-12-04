/**
 * P2 item 2 — consolidated agreement section of Google's deal card. Server-built view; the client
 * renders it and sends the party's own words. Run:
 *   ../../scripts/node_modules/.bin/tsx --tsconfig test/tsconfig.surfaces.json --test test/p2-deal-terms.test.tsx
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { DealTermsSection, type DealTermsView } from "../src/features/ai/DealCardPanel";

const lines = [
  { key: "items", label: "المنتجات والكمية", value: "كرسي مكتب × 1" },
  { key: "total", label: "السعر النهائي", value: "40.000 JOD" },
  { key: "place", label: "مكان التسليم", value: "مول تاج" },
  { key: "payment", label: "طريقة الدفع (مباشرة بين الطرفين)", value: "كليك (CliQ)" },
];
const notice = "الاتفاق سجل لما وافق عليه الطرفان. الدفع مباشر بينكما، ولا يستلم جاسم الأموال ولا يحتفظ بها ولا يحوّلها.";
const proposed: DealTermsView = {
  current: { version: 2, status: "PROPOSED", statusLabel: "بانتظار موافقة الطرفين", lines, proposedBy: "SELLER", approvals: { buyer: false, seller: true }, awaiting: ["BUYER"], outdated: false, agreedAt: null },
  previousVersion: 1,
  changes: [{ key: "place", label: "مكان التسليم", before: "خلدا", after: "مول تاج" }],
  actions: ["APPROVE_TERMS", "PROPOSE_TERMS"],
  hint: null,
  notice,
};

test("P2-TERMS-1 proposed version: lines, approvals, changes from the previous version, approve sends the party's words", () => {
  const html = renderToStaticMarkup(<DealTermsSection terms={proposed} viewerRole="BUYER" reference="a1b2c3d4" active onSend={() => undefined} />);
  assert.ok(html.includes('data-terms-status="PROPOSED"'));
  assert.ok(html.includes("النسخة 2"));
  assert.ok(html.includes("مول تاج") && html.includes("40.000 JOD"));
  assert.ok(html.includes('data-testid="deal-terms-approval-seller" data-approved="true"'));
  assert.ok(html.includes('data-testid="deal-terms-approval-buyer" data-approved="false"'));
  assert.ok(html.includes("المشتري (أنت)") && html.includes("لم يوافق بعد"));
  assert.ok(html.includes("إلا بموافقة صريحة من البائع والمشتري على النسخة 2 نفسها — بانتظار: أنت"));
  assert.ok(html.includes('data-testid="deal-terms-changes"') && html.includes("<del") && html.includes("خلدا"));
  assert.ok(html.includes("أوافق على النسخة 2"));
  assert.ok(html.includes("لا يستلم جاسم الأموال"));
});

test("P2-TERMS-2 agreed version shows no buttons; an inactive or historical card never offers actions", () => {
  const agreed: DealTermsView = { ...proposed, current: { ...proposed.current!, status: "AGREED", statusLabel: "اتفاق نهائي بموافقة الطرفين", approvals: { buyer: true, seller: true }, awaiting: [], agreedAt: "2026-12-04T10:00:00Z" }, actions: [] };
  const html = renderToStaticMarkup(<DealTermsSection terms={agreed} viewerRole="SELLER" reference="a1b2c3d4" active onSend={() => undefined} />);
  assert.ok(html.includes("اتفاق نهائي بموافقة الطرفين"));
  assert.ok(!html.includes("<button"));
  const inactive = renderToStaticMarkup(<DealTermsSection terms={proposed} viewerRole="BUYER" reference="a1b2c3d4" active={false} onSend={() => undefined} />);
  assert.ok(!inactive.includes("<button"), "an old card in the history cannot approve");
});

test("P2-TERMS-4 freshly prepared version: neither party shown as approved, the preparer included", () => {
  const fresh: DealTermsView = { ...proposed, current: { ...proposed.current!, version: 1, proposedBy: "BUYER", approvals: { buyer: false, seller: false }, awaiting: ["SELLER", "BUYER"] }, previousVersion: null, changes: [] };
  const html = renderToStaticMarkup(<DealTermsSection terms={fresh} viewerRole="BUYER" reference="a1b2c3d4" active onSend={() => undefined} />);
  assert.ok(!html.includes('data-approved="true"'), "preparing is not approving");
  assert.ok(html.includes("أوافق على النسخة 1"), "the preparer approves with their own action");
  assert.ok(html.includes("بانتظار: البائع وأنت"));
});

test("P2-TERMS-3 no version yet: hint only, and the prepare button only when the server allows it", () => {
  const none: DealTermsView = { current: null, previousVersion: null, changes: [], actions: [], hint: "يُجهَّز الاتفاق النهائي بعد الاتفاق على طريقة الدفع.", notice };
  const html = renderToStaticMarkup(<DealTermsSection terms={none} viewerRole="BUYER" reference="a1b2c3d4" active onSend={() => undefined} />);
  assert.ok(html.includes('data-terms-status="NONE"'));
  assert.ok(html.includes("بعد الاتفاق على طريقة الدفع"));
  assert.ok(!html.includes("<button"));
  const ready = renderToStaticMarkup(<DealTermsSection terms={{ ...none, actions: ["PROPOSE_TERMS"], hint: null }} viewerRole="BUYER" reference="a1b2c3d4" active onSend={() => undefined} />);
  assert.ok(ready.includes("تجهيز الاتفاق النهائي"));
});
