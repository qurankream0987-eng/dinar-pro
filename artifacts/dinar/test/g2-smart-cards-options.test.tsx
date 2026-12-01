/**
 * G2 Interactive Smart Cards (7 card types) & Product Options UI (Task 15) unit tests.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { renderToStaticMarkup } from "react-dom/server";
import { Router } from "wouter";
import {
  ActionCard,
  ComparisonCard,
  OptionsCard,
  ProductCard,
  ResultCard,
  StatusCard,
  StoreCard,
} from "../src/features/ai/surface/SmartCards";
import { SmartStoreCardView } from "../src/features/ai/smart-store/SmartStoreCardView";
import { SmartStoreCard } from "@workspace/api-zod/smart-store-card";

const render = (node: React.ReactElement) =>
  renderToStaticMarkup(<Router ssrPath="/">{node}</Router>);

test("G2.1 All 7 canonical smart cards render cleanly with missing-data safety", () => {
  const productHtml = render(
    <ProductCard title="سماعة لاسلكية" priceLabel={null} available={true} sellerName="متجر النخبة" />,
  );
  assert.ok(productHtml.includes('data-testid="smart-product-card"'));
  assert.ok(productHtml.includes('data-testid="smart-product-card-no-price"'));

  const storeHtml = render(
    <StoreCard
      name="متجر النخبة"
      verified
      city="الكويت"
      highlights={[
        { id: "p1", title: "هاتف ذكي", priceLabel: "199.000 د.ك", available: true },
        { id: "p2", title: "غطاء حماية", priceLabel: "4.000 د.ك", available: false },
      ]}
    />,
  );
  assert.ok(storeHtml.includes('data-testid="smart-store-summary-card"'));
  assert.ok(storeHtml.includes("غير متوفر"));

  const comparisonHtml = render(
    <ComparisonCard
      title="مقارنة الخيارات"
      columns={[
        { key: "price", label: "السعر" },
        { key: "warranty", label: "الضمان" },
      ]}
      items={[
        { id: "a", title: "العرض الأول", badge: "موصى به", attributes: { price: "120 د.ك", warranty: "سنتان" } },
        { id: "b", title: "العرض الثاني", attributes: { price: "110 د.ك", warranty: null } },
      ]}
    />,
  );
  assert.ok(comparisonHtml.includes('data-testid="smart-comparison-card"'));
  assert.ok(comparisonHtml.includes("غير متوفر"));

  const actionPending = render(
    <ActionCard
      title="تأكيد الطلب"
      description="سيتم إرسال الطلب إلى البائع بعد تأكيدك."
      status="PENDING_CONFIRMATION"
      onConfirm={() => {}}
      onCancel={() => {}}
    />,
  );
  assert.ok(actionPending.includes('data-testid="smart-action-card-confirm"'));
  assert.ok(actionPending.includes('data-testid="smart-action-card-cancel"'));

  const actionConfirmed = render(
    <ActionCard
      title="تأكيد الطلب"
      description="تم إرسال الطلب."
      status="CONFIRMED"
      onConfirm={() => {}}
    />,
  );
  assert.ok(!actionConfirmed.includes('data-testid="smart-action-card-confirm"'));

  const statusHtml = render(
    <StatusCard
      title="تتبع الطلب #501"
      statusLabel="قيد التجهيز"
      updatedAt="15:30"
      steps={[
        { label: "تم الاستلام", state: "DONE" },
        { label: "التجهيز", state: "CURRENT" },
        { label: "التسليم", state: "PENDING" },
      ]}
    />,
  );
  assert.ok(statusHtml.includes('data-testid="smart-status-card"'));
  assert.ok(statusHtml.includes("قيد التجهيز"));

  const resultHtml = render(
    <ResultCard
      title="نتيجة العملية"
      summary="تم حفظ اختيارك بنجاح."
      facts={[{ label: "المرجع", value: "ORD-501", ltr: true }]}
      details={<p>تفاصيل إضافية</p>}
    />,
  );
  assert.ok(resultHtml.includes('data-testid="smart-result-card"'));
  assert.ok(resultHtml.includes("ORD-501"));
});

test("G2.2 OptionsCard supports color swatches, sizes, multi-select, quantity, unavailable options & server-only quote", () => {
  const html = render(
    <OptionsCard
      title="خيارات المنتج"
      groups={[
        {
          groupId: "color",
          label: "اللون",
          style: "SWATCH",
          options: [
            { id: "navy", label: "كحلي", color: "#0b2447", available: true, selected: true },
            { id: "gold", label: "ذهبي", color: "#f2b84b", available: false, selected: false },
          ],
        },
        {
          groupId: "size",
          label: "المقاس",
          style: "SIZE",
          options: [
            { id: "m", label: "M", available: true, selected: true },
            { id: "xl", label: "XL", deltaLabel: "2.500 د.ك", available: true, selected: false },
          ],
        },
        {
          groupId: "addons",
          label: "إضافات",
          style: "MULTI",
          options: [
            { id: "gift", label: "تغليف هدية", deltaLabel: "1.000 د.ك", available: true, selected: true },
          ],
        },
      ]}
      quantity={2}
      onSelectOption={() => {}}
      onQuantityChange={() => {}}
      quote={{
        totalLabel: "27.000 د.ك",
        final: true,
        lines: [
          { label: "السعر الأساسي × 2", amountLabel: "26.000 د.ك" },
          { label: "تغليف هدية", amountLabel: "1.000 د.ك" },
        ],
      }}
      primaryActionLabel="إضافة إلى السلة"
      onPrimaryAction={() => {}}
    />,
  );
  assert.ok(html.includes('data-testid="smart-options-card-opt-color-gold"'));
  assert.ok(html.includes('data-available="false"'));
  assert.ok(html.includes("(غير متاح)"));
  assert.ok(html.includes("+2.500 د.ك"));
  assert.ok(html.includes('data-testid="smart-options-card-total"'));
  assert.ok(html.includes("27.000 د.ك"));
  assert.ok(html.includes('data-testid="smart-options-card-quote-lines"'));
  assert.ok(html.includes('data-testid="smart-options-card-qty-value"'));
});

test("G2.3 OptionsCard displays honest server-price notice when quote is absent and locks controls when busy", () => {
  const html = render(
    <OptionsCard
      title="Product Options"
      dir="ltr"
      busy
      groups={[
        {
          groupId: "size",
          label: "Size",
          style: "SIZE",
          options: [{ id: "s", label: "S", available: true, selected: true }],
        },
      ]}
      quote={null}
      onSelectOption={() => {}}
      primaryActionLabel="Add to cart"
      onPrimaryAction={() => {}}
    />,
  );
  assert.ok(html.includes('dir="ltr"'));
  assert.ok(html.includes('data-testid="smart-options-card-no-quote"'));
  assert.ok(html.includes("Updating price..."));
  assert.ok(html.includes('aria-busy="true"'));
});

test("G2.4 SmartStoreCardView renders variant deltas, unavailable options, itemized quote lines, busy requoting & stale banners", () => {
  const fixture = SmartStoreCard.parse({
    cardId: "card-g2-1",
    revision: 2,
    vertical: "FASHION",
    store: { name: "متجر النخبة", kind: "BUSINESS", sponsored: false, verified: true, mode: "SELL_INSIDE_JASSIM" },
    sections: [
      {
        kind: "VARIANT_PICKER",
        groupId: "size",
        label: "المقاس",
        style: "SIZE",
        options: [
          { id: "m", label: "M", available: true, selected: true },
          { id: "xl", label: "XL", delta: { minor: 2500, currency: "KWD", scale: 3, label: "2.500 د.ك" }, available: true, selected: false },
          { id: "xxl", label: "XXL", available: false, selected: false },
        ],
      },
    ],
    primaryAction: { kind: "ADD_TO_CART", label: "إضافة إلى السلة" },
    quote: {
      total: { minor: 17500, currency: "KWD", scale: 3, label: "17.500 د.ك" },
      lines: [
        { label: "السعر الأساسي", amount: { minor: 15000, currency: "KWD", scale: 3, label: "15.000 د.ك" } },
        { label: "مقاس XL", amount: { minor: 2500, currency: "KWD", scale: 3, label: "2.500 د.ك" } },
      ],
      final: true,
    },
    status: "READY",
  });

  const busyHtml = render(<SmartStoreCardView card={fixture} busy onEvent={() => {}} />);
  assert.ok(busyHtml.includes('data-testid="smart-store-card"'));
  assert.ok(busyHtml.includes('data-testid="smart-store-requoting"'));
  assert.ok(busyHtml.includes('data-testid="smart-store-quote-lines"'));
  assert.ok(busyHtml.includes("+2.500 د.ك"));
  assert.ok(busyHtml.includes("(غير متاح)"));
  assert.ok(busyHtml.includes('aria-busy="true"'));

  const staleHtml = render(
    <SmartStoreCardView
      card={{ ...fixture, status: "STALE" }}
      onEvent={() => {}}
    />,
  );
  assert.ok(staleHtml.includes('data-testid="smart-store-status-banner"'));
  assert.ok(staleHtml.includes("تغيّرت بيانات المنتج لدى المتجر"));
});
