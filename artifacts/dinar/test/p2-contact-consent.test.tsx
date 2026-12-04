/**
 * P2.1b — a party's own number is shared with the other party of one order only by explicit,
 * informed consent (what, to whom), and can be withdrawn. Run:
 *   ../../scripts/node_modules/.bin/tsx --tsconfig test/tsconfig.surfaces.json --test test/p2-contact-consent.test.tsx
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { MyContactSharing, contactSharingPreview } from "../src/features/ai/OrderSettlementCard";

const mine = { phone: false, whatsapp: false, grantedAt: null, number: "+962790000001", phoneVerified: false, recipientRole: "SELLER" as const, recipientName: "متجر أحمد", preview: "" };

test("P2-CONSENT-1 not sharing by default: nothing implied by the order, choices only", () => {
  const html = renderToStaticMarkup(<MyContactSharing mine={mine} closed={false} busy={false} onSave={() => undefined} />);
  assert.ok(html.includes('data-sharing="false"'));
  assert.ok(html.includes("لا يظهر رقمك لـالبائع إلا إذا وافقت أنت على ذلك"));
  assert.ok(html.includes("مشاركة رقمي…") && html.includes("مشاركة رقمي وواتساب…"));
  assert.ok(!html.includes("+962790000001"), "the number is not even printed until the party opens the confirmation");
});

test("P2-CONSENT-2 the confirmation states the exact number, channels, recipient and scope", () => {
  const both = contactSharingPreview(mine, { phone: true, whatsapp: true });
  assert.match(both, /رقمك للاتصال وواتساب \(\+962790000001، رقم غير متحقق منه\) لـالبائع «متجر أحمد» في هذا الطلب فقط/);
  assert.match(both, /يمكنك إيقاف المشاركة في أي وقت/);
  assert.match(contactSharingPreview({ ...mine, phoneVerified: true, recipientRole: "BUYER", recipientName: "سارة" }, { phone: false, whatsapp: true }), /رقمك على واتساب \(\+962790000001\) لـالمشتري «سارة»/);
});

test("P2-CONSENT-3 sharing state is shown with a stop button; a closed order offers no new sharing", () => {
  const html = renderToStaticMarkup(<MyContactSharing mine={{ ...mine, phone: true, whatsapp: true, grantedAt: "2026-12-04T10:00:00Z" }} closed={false} busy={false} onSave={() => undefined} />);
  assert.ok(html.includes('data-sharing="true"'));
  assert.ok(html.includes("تشارك رقمك وواتساب مع البائع «متجر أحمد» بموافقتك"));
  assert.ok(html.includes("إيقاف المشاركة"));
  const closed = renderToStaticMarkup(<MyContactSharing mine={mine} closed busy={false} onSave={() => undefined} />);
  assert.ok(!closed.includes("مشاركة رقمي…"));
});
